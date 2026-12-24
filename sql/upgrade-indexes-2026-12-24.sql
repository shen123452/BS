-- 增量索引优化脚本（兼容 MySQL 5.7.12+ 与 MySQL 8.x）
-- 日期：2026-12-24
-- 用途：为既有 glucose_db 补齐高频查询与定时清理所需的组合索引；空库直接执行 schema.sql 即可。
-- 注意：执行前请先备份目标库；若索引已存在将报错停止（不建议使用 --force）。

ALTER TABLE glucose_record
  ADD INDEX idx_measured_at (measured_at);

ALTER TABLE alert_record
  ADD INDEX idx_event_status_time (event_status, last_abnormal_at);

ALTER TABLE qa_message
  ADD INDEX idx_role_status_updated (role, status, updated_at);

ALTER TABLE kb_chunk
  ADD INDEX idx_doc_index_model (doc_id, index_version, embedding_model);
