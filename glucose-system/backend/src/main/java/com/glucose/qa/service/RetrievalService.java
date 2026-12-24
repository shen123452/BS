package com.glucose.qa.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.glucose.config.AppProperties;
import com.glucose.knowledge.entity.KbChunk;
import com.glucose.knowledge.entity.KbDocument;
import com.glucose.knowledge.mapper.KbChunkMapper;
import com.glucose.knowledge.mapper.KbDocumentMapper;
import com.glucose.knowledge.service.EmbeddingService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 检索:优先当前启用且 READY 文档的向量余弦 Top-K;Embedding 不可用或未命中时降级中文 bi-gram 关键词检索。
 * 查询只选择启用、READY、未删除且版本/模型匹配的切片;停用文档立即退出。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class RetrievalService {

    private static final Pattern ASCII_TOKEN = Pattern.compile("[a-z0-9]{2,}");
    private static final Pattern CJK_RUN = Pattern.compile("[\\u4e00-\\u9fa5]{2,}");
    private static final Set<String> STOP_BIGRAMS = Set.of(
            "请问", "什么", "怎么", "怎样", "如何", "哪些", "一下", "意思",
            "介绍", "解释", "为什", "么样", "是否", "可以", "应该", "有没有"
    );

    private final KbDocumentMapper documentMapper;
    private final KbChunkMapper chunkMapper;
    private final EmbeddingService embeddingService;
    private final AppProperties props;

    public record Hit(String citationId, Long docId, Long chunkId, String title, int documentVersion,
                      String sourceTitle, String sourceVersion, String content, double score, String sourceUrl) {
    }

    public record RetrievalResult(List<Hit> hits, String mode) {
    }

    public long enabledDocumentCount() {
        Long count = documentMapper.selectCount(Wrappers.<KbDocument>lambdaQuery().eq(KbDocument::getStatus, 1));
        return count == null ? 0 : count;
    }

    public String currentEmbeddingModel() {
        return embeddingService != null && embeddingService.available() ? embeddingService.model() : null;
    }

    public RetrievalResult retrieve(String question) {
        if (embeddingService.available()) {
            try {
                List<Hit> hits = vectorSearch(question);
                if (!hits.isEmpty()) return new RetrievalResult(hits, "VECTOR");
            } catch (Exception e) {
                log.warn("vector search failed, fallback to keyword: {}", e.getMessage());
            }
        }
        return new RetrievalResult(keywordSearch(question), "KEYWORD");
    }

    private List<Hit> vectorSearch(String question) {
        List<KbDocument> docs = documentMapper.selectList(Wrappers.<KbDocument>lambdaQuery()
                .eq(KbDocument::getStatus, 1)
                .eq(KbDocument::getIndexStatus, "READY"));
        Map<Long, KbDocument> docMap = new HashMap<>();
        Set<String> activeVersions = new LinkedHashSet<>();
        for (KbDocument doc : docs) {
            if (doc.getActiveIndexVersion() != null && !doc.getActiveIndexVersion().isBlank()) {
                docMap.put(doc.getId(), doc);
                activeVersions.add(doc.getActiveIndexVersion());
            }
        }
        if (docMap.isEmpty() || activeVersions.isEmpty()) {
            return List.of();
        }
        float[] queryVector = embeddingService.embed(question);
        // SQL 层按 docId + activeIndexVersion + embeddingModel 精确过滤，杜绝拉取历史版本 BLOB
        List<KbChunk> candidates = chunkMapper.selectList(Wrappers.<KbChunk>lambdaQuery()
                .in(KbChunk::getDocId, docMap.keySet())
                .in(KbChunk::getIndexVersion, activeVersions)
                .eq(KbChunk::getEmbeddingModel, embeddingService.model()));
        List<Hit> all = new ArrayList<>();
        for (KbChunk chunk : candidates) {
            KbDocument doc = docMap.get(chunk.getDocId());
            // 新旧模型向量不能混算;仅当前文档版本+索引版本+模型+维度
            if (doc == null || doc.getActiveIndexVersion() == null
                    || !doc.getActiveIndexVersion().equals(chunk.getIndexVersion())
                    || !Objects.equals(doc.getDocumentVersion(), chunk.getDocumentVersion())
                    || !Objects.equals(embeddingService.model(), chunk.getEmbeddingModel())
                    || chunk.getDim() == null || chunk.getDim() != queryVector.length
                    || chunk.getEmbedding() == null || chunk.getEmbedding().length != queryVector.length * 4) {
                continue;
            }
            float score = EmbeddingService.cosine(queryVector, EmbeddingService.fromBytes(chunk.getEmbedding()));
            if (score >= props.getQa().getSimilarityThreshold()) {
                all.add(toHit(doc, chunk, score));
            }
        }
        all.sort((a, b) -> Double.compare(b.score(), a.score()));
        int k = Math.min(props.getQa().getRetrievalTopK(), all.size());
        List<Hit> top = new ArrayList<>(all.subList(0, k));
        for (int i = 0; i < top.size(); i++) {
            top.set(i, new Hit("S" + (i + 1), top.get(i).docId(), top.get(i).chunkId(), top.get(i).title(),
                    top.get(i).documentVersion(), top.get(i).sourceTitle(), top.get(i).sourceVersion(),
                    top.get(i).content(), top.get(i).score(), top.get(i).sourceUrl()));
        }
        return top;
    }

    private List<Hit> keywordSearch(String question) {
        List<KbDocument> docs = documentMapper.selectList(Wrappers.<KbDocument>lambdaQuery()
                .eq(KbDocument::getStatus, 1)
                .eq(KbDocument::getIndexStatus, "READY"));
        if (docs == null || docs.isEmpty()) {
            return List.of();
        }
        List<String> terms = extractSearchTerms(question);
        if (terms.isEmpty()) {
            return List.of();
        }
        List<Hit> hits = new ArrayList<>();
        int citation = 1;
        for (KbDocument doc : docs) {
            if (doc.getIndexStatus() != null && !"READY".equals(doc.getIndexStatus())) {
                continue;
            }
            double score = 0;
            String content = doc.getContent() == null ? "" : doc.getContent().toLowerCase(Locale.ROOT);
            String title = doc.getTitle() == null ? "" : doc.getTitle().toLowerCase(Locale.ROOT);
            for (String term : terms) {
                double weight = term.length() >= 3 ? 1.5 : 1.0;
                if (content.contains(term)) score += weight;
                if (title.contains(term)) score += 2.0 * weight;
            }
            if (score > 0) {
                String excerpt = doc.getContent().length() > 400
                        ? doc.getContent().substring(0, 400) : doc.getContent();
                hits.add(new Hit(null, doc.getId(), null, doc.getTitle(),
                        doc.getDocumentVersion() == null ? 1 : doc.getDocumentVersion(),
                        doc.getSourceTitle(),
                        doc.getSourceVersion() == null ? "" : doc.getSourceVersion(),
                        excerpt, score, doc.getSourceUrl()));
            }
        }
        hits.sort((a, b) -> Double.compare(b.score(), a.score()));
        List<Hit> top = new ArrayList<>();
        for (Hit hit : hits.subList(0, Math.min(props.getQa().getRetrievalTopK(), hits.size()))) {
            top.add(new Hit("S" + citation++, hit.docId(), hit.chunkId(), hit.title(), hit.documentVersion(),
                    hit.sourceTitle(), hit.sourceVersion(), hit.content(), hit.score(), hit.sourceUrl()));
        }
        return top;
    }

    /** 兼容无空格中文长问句与英文缩写：去疑问停用词 + 保留短词 + 抽出中文 bi-gram。 */
    static List<String> extractSearchTerms(String question) {
        if (question == null || question.isBlank()) {
            return List.of();
        }
        String normalized = question.toLowerCase(Locale.ROOT)
                .replaceAll("请问|请介绍一下|介绍一下|解释一下|是什么意思|什么是|是什么|有哪些|为什么|怎么办|如何|怎么|怎样|一下|吗|呢|的|了", " ")
                .replaceAll("[^\\u4e00-\\u9fa5a-z0-9]", " ");
        Set<String> terms = new LinkedHashSet<>();
        Matcher ascii = ASCII_TOKEN.matcher(normalized);
        while (ascii.find()) {
            terms.add(ascii.group());
        }
        Matcher cjk = CJK_RUN.matcher(normalized);
        while (cjk.find()) {
            String run = cjk.group();
            if (run.length() <= 4 && !STOP_BIGRAMS.contains(run)) {
                terms.add(run);
            }
            // 对中文连续词串切出 2 字 bi-gram，大幅提升“血糖高吃什么好”等无空格问句的召回率
            for (int i = 0; i <= run.length() - 2; i++) {
                String bi = run.substring(i, i + 2);
                if (!STOP_BIGRAMS.contains(bi)) {
                    terms.add(bi);
                }
            }
        }
        return new ArrayList<>(terms);
    }

    private static RetrievalService.Hit toHit(KbDocument doc, KbChunk chunk, double score) {
        return new Hit(null, doc.getId(), chunk.getId(), doc.getTitle(), doc.getDocumentVersion(),
                doc.getSourceTitle(), doc.getSourceVersion() == null ? "" : doc.getSourceVersion(),
                chunk.getContent(), score, doc.getSourceUrl());
    }
}
