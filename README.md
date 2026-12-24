# 糖尿病血糖时序监测与智能问答管理系统

本科毕业设计项目：围绕 **血糖记录 → 分来源时序分析 → 异常预警 → 医生随访处理 → 有依据的智能问答** 构建三端闭环健康管理辅助系统（仅供健康管理辅助与教学演示，不构成临床诊断、处方或调药建议）。

## 核心特性

- **三角色权限隔离**：支持 `PATIENT`（患者）、`DOCTOR`（医生）、`ADMIN`（管理员）；医生仅可访问已绑定患者并支持即时解绑，管理员访问健康数据记录审计日志。
- **分来源血糖记录与导入**：
  - 支持手工录入、编辑与删除 SMBG（指尖血）记录，内置分钟级重复校验与六类目标范围。
  - 支持标准 CGM CSV 导入（含预检、错误明细、确认、幂等与整批撤销），仓库根目录提供示例模板 [`cgm-import-template.csv`](cgm-import-template.csv)。
- **口径严谨的时序分析**：
  - SMBG 以离散测量点展示，CGM 缺测区间显式断线，不混用口径。
  - 支持 7/14/30 天完整日统计、互斥的 TIR/TAR/TBR、合格 14 日 CGM 的 GMI 与 30 分钟分槽 AGP 风格分位图。
  - 提供非诊断性 30/60 分钟短期 CGM 趋势推算参考（阻尼 Holt 双指数平滑 + 95% 预测区间），显式标注基准时间、实时/历史窗口状态与数据不足提示。
- **异常预警与医患随访闭环**：
  - 连续异常合并为预警事件，支持待处理优先排序、处理版本冲突控制、随访备注与处理人回显。
  - 支持患者用药计划与每日服药打卡/跳过/撤销。
  - 医生可在绑定患者的问答会话中发送人工回复，患者端首页及时展示回复提醒。
- **有依据的智能问答（RAG）**：
  - 患者端支持 SSE 流式分块回答（`POST /api/app/qa/ask/stream`，失败自动降级同步接口），结合会话历史、用药、预警与短期趋势摘要生成回答。
  - 回答附带真实知识库引用快照，患者端与管理端均可进行原文溯源核验；无外部模型配置时按已审核资料摘录或未覆盖规则安全降级。
- **管理端工作台与数据导出**：
  - 桌面优先且适配 390px 窄屏的浅色医疗风格界面，涵盖工作台概览、患者/医生管理、趋势与 AGP 分析、预警处理、问答与知识库索引管理、受权限控制的 CSV / Excel（XLSX）导出。

## 技术栈

| 模块 | 目录 | 技术栈 | 默认端口 |
| --- | --- | --- | --- |
| 后端服务 | `glucose-system/backend` | Java 17+、Spring Boot 3.3.5、Spring Security、MyBatis-Plus 3.5.7、MySQL、Redis、JWT、SpringDoc OpenAPI | `8083` |
| Web 管理端 | `glucose-system/admin-web` | Vue 3、Vite 5、Pinia、Vue Router、Element Plus | `5174` |
| 患者端小程序 | `glucose-system/patient-miniapp` | 微信原生小程序（WXML / WXSS / CommonJS / Canvas 2D） | 微信开发者工具 |
| 自动化与验收测试 | `glucose-system/tests` | Node.js 原生测试、本地隔离集成验收、接口契约校验 | — |

## 仓库目录结构

```text
.
├── README.md                              # 仓库总览（本文件）
├── PRODUCT.md                             # 产品定位、指标口径与功能边界说明
├── DESIGN.md                              # 设计系统与界面规范
├── cgm-import-template.csv                # CGM CSV 导入模板
├── sql/
│   ├── schema.sql                         # 空库初始化建表脚本
│   ├── upgrade-medication-2026-10-25.sql  # 用药相关增量升级脚本
│   └── upgrade-indexes-2026-12-24.sql     # 索引优化升级脚本
└── glucose-system/
    ├── README.md                          # 详细开发、运行、联调与验收日志
    ├── backend/                           # Spring Boot 后端工程
    ├── admin-web/                         # Vue 3 管理端工程
    ├── patient-miniapp/                   # 微信原生小程序工程
    └── tests/                             # 小程序行为测试、契约检查与本地隔离验收脚本
```

## 快速开始

### 环境要求

- **JDK 17+**（实际验证使用 JDK 21）与 **Maven**
- **Node.js** 与 **npm**（实际验证使用 Node 24）
- **MySQL**（隔离验收使用 MySQL 8.4，本地联调兼容 MySQL 5.7）与 **Redis**（Redis 7 / 5）
- 患者端调试需安装 **微信开发者工具**

### 1. 初始化数据库

仅向**独立空库**导入初始化脚本（请勿直接覆盖已有业务库）：

```sql
SOURCE sql/schema.sql;
```

### 2. 启动后端服务

通过环境变量注入数据库与 Redis 配置（`DB_HOST`、`DB_PORT`、`DB_NAME`、`DB_USER`、`DB_PASSWORD`、`REDIS_HOST`、`REDIS_PORT`、`REDIS_PASSWORD`），不要将真实凭据写入仓库：

```powershell
cd glucose-system/backend
mvn -B -ntp package
java -jar target/glucose-backend.jar --spring.profiles.active=dev
```

- Swagger 接口文档：<http://127.0.0.1:8083/swagger-ui.html>
- `dev` 环境首次启动默认管理员为 `admin / admin123`（可通过 `GLUCOSE_ADMIN_USERNAME`、`GLUCOSE_ADMIN_PASSWORD` 覆盖）。
- 如需接入阿里百炼（`qwen-plus` / `text-embedding-v3`），可复制 `glucose-system/backend/application-local.yml.example` 为 `application-local.yml`（已被 `.gitignore` 忽略），或直接运行 `glucose-system/backend/start-bailian.ps1`。
- 如需生成本地隔离合成演示数据（`demo_patient`，14 天 CGM + SMBG 样本），启动时附加参数 `--app.demo.enabled=true`。

### 3. 启动 Web 管理端

```powershell
cd glucose-system/admin-web
npm ci
npm run dev
```

浏览器访问：<http://127.0.0.1:5174>（开发代理自动将 `/api` 转发至 `127.0.0.1:8083`）。

### 4. 打开微信原生小程序

使用 **微信开发者工具** 导入 `glucose-system/patient-miniapp` 目录：

- 开发阶段可在开发者工具中关闭“不校验合法域名”。
- 接口地址指向本机时，登录页支持无 AppID 情况下的隔离开发账号调试；真机预览需在 `utils/request.js` 中配置可达地址。

## 测试与验收

```powershell
# 后端单元测试与打包
cd glucose-system/backend
mvn -B -ntp test
mvn -B -ntp package

# 管理端行为测试与生产构建
cd ../admin-web
npm test
npm run build
```

在仓库根目录执行小程序行为测试、运行中服务契约检查与本地隔离全流程验收：

```powershell
# 患者端小程序行为测试
npm test --prefix glucose-system/tests

# 校验运行中的 8083 后端 OpenAPI 核心契约
node glucose-system/tests/runtime-contract.mjs

# Docker 临时 MySQL 8.4 + Redis 7 全流程隔离验收（需启动 Docker 且 13316/16386/18083 端口空闲）
node glucose-system/tests/local-acceptance.mjs
```

## 相关文档

- 详细运行参数、阿里百炼联调、演示数据与历史验收记录：[`glucose-system/README.md`](glucose-system/README.md)
- 产品需求与指标口径定义：[`PRODUCT.md`](PRODUCT.md)
- 界面与设计系统规范：[`DESIGN.md`](DESIGN.md)
