# Quota Desk

macOS 本地 AI 订阅与用量面板。按额度池查看可用比例和重置时间，比较套餐满额估值与上期利用率，按 Agent 或模型汇总用量，也可以选配 Quote/0 墨水屏。

## 本地运行

使用 Node.js 22.13+ 或更新版本。项目使用 Node 内置模块，无需安装 npm 依赖。

```sh
npm test
npm start
```

打开终端显示的本机地址。桌面版需要 macOS、Xcode 命令行工具和 Swift。运行 `npm run build:desktop` 后打开 `dist/Quota Desk.app`。完整打包使用 `npm run build:native`，需本机 Node 发行版附带 LICENSE。应用采用本地签名，未公证。

## 数据和权限

- 先选择要显示的订阅。不同来源可能需要本机客户端、已登录的浏览器、辅助功能或自动化授权。只为需要的来源开启权限。部分连接器需要额外的 Python 3 或 Tabbit CLI 环境。
- 额度和统计保存在本机。刷新可能通过登录态请求对应服务，或启动应用。手机访问和墨水屏推送为可选功能，启用后会向相应设备或服务提供显示数据。
- 时间按新加坡时区呈现。用量的覆盖范围取决于可读记录。空值表示缺少可核验的数据。满额和 API 月值为估算，不代表实际账单。
- 请勿提交本机数据目录、登录信息、设备密钥、导出记录或调试日志。

## 许可

本次发布的原创部分采用 [MITNC-1.1](LICENSE)（MIT + No Capture），属于源码可见许可。符合许可条件的使用者可以商用。既往已按 MIT 授权的版本保留原许可。第三方组件和声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [LICENSES](LICENSES/)。
