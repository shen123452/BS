package com.glucose.glucose.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.glucose.glucose.entity.GlucoseRecord;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Param;

import java.util.List;

public interface GlucoseRecordMapper extends BaseMapper<GlucoseRecord> {

    @Insert("""
            <script>
            INSERT INTO glucose_record
              (patient_id, measured_at, glucose_mmol, data_source, ingest_method, data_kind,
               measure_type, sample_interval_minutes, batch_id, risk_flag, note)
            VALUES
            <foreach collection="list" item="r" separator=",">
              (#{r.patientId}, #{r.measuredAt}, #{r.glucoseMmol}, #{r.dataSource}, #{r.ingestMethod}, #{r.dataKind},
               #{r.measureType}, #{r.sampleIntervalMinutes}, #{r.batchId}, #{r.riskFlag}, #{r.note})
            </foreach>
            </script>
            """)
    int insertBatch(@Param("list") List<GlucoseRecord> list);
}
