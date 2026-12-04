# 寻芳阁 HiFi 社区

按型号查询耳机频响、用 32 段参数 EQ 调整网页播放器、分享听感。在线体验 https://xunfang-hifi.website/

## 在本机运行

在项目根目录运行：

```sh
python3 -m http.server 8000 --directory dist
```

打开 http://localhost:8000 。型号查询、曲线和 EQ 可通过静态服务器使用。浏览器能否读取 USB 取决于平台支持与用户授权。设备名称匹配是辅助判断，不能证明硬件所有权。

登录、评分和评论通过 api/forum.js 和私有 Vercel Blob 存储提供。开发完整应用时运行 npm ci，在自己的 Vercel 项目连接私有 Blob 存储，然后用 vercel dev 运行。BLOB_READ_WRITE_TOKEN 只放在服务端环境变量中。

## 参与贡献

欢迎直接提 Issue 或从 fork 发起 Pull Request，也欢迎使用 AI 辅助编写、翻译和测试。请在 PR 中说明改动、验证方式和已知限制。提交新数据时请附原始出处与授权信息。USB 兼容性反馈请附手机型号、浏览器、连接方式和可复现步骤。

## 许可与素材

项目原创程序和文档采用 MIT 许可证。AutoEq、蓝牙厂商数据库及 USB ID 数据的来源和随附许可见 THIRD_PARTY.md。寻芳阁名称和 Logo 用于识别本项目。开源包的试听片段使用合成测试音。
