# 嗨呀·音遇｜众神来信 001 测试服

Node.js + PostgreSQL 跨设备测试服。`public/index.html` 需要上传完整原版网页（包含卡图约 5 MB），才可显示抽卡界面。

Render 设置：Build `npm install`，Start `npm start`；环境变量 `ADMIN_KEY` 及 `DATABASE_URL` 必填。

API：`/api/health`。测试阶段，玩家身份仍按玩家 ID＋主播 ID 校验，不适合正式奖金活动。
