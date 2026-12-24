package com.glucose.knowledge.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.glucose.knowledge.entity.KbChunk;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.Collection;
import java.util.List;
import java.util.Map;

public interface KbChunkMapper extends BaseMapper<KbChunk> {

    @Select("""
            <script>
            SELECT doc_id AS docId, index_version AS indexVersion, COUNT(*) AS cnt
            FROM kb_chunk
            WHERE doc_id IN
            <foreach collection="docIds" item="id" open="(" separator="," close=")">
              #{id}
            </foreach>
            GROUP BY doc_id, index_version
            </script>
            """)
    List<Map<String, Object>> countByDocIds(@Param("docIds") Collection<Long> docIds);
}
