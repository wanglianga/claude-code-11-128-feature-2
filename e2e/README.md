# E2E（开发期浏览器验证）

这些脚本使用 Playwright + 真实 Chromium 验证构建产物，不参与运行时，也不是交付物的一部分。

前置：

- 已安装 `playwright`（能被 `require('playwright')` 解析，或在 `/tmp/npm-cache/_npx/playwright-root/node_modules/playwright` 下；
  可用 `npm i -D playwright && npx playwright install chromium` 安装到项目内）。
- 已启动构建产物服务：`npm run build && node server.mjs`（默认 `http://127.0.0.1:4173`）。
- `CHROME_BIN` 指向 Chromium 可执行文件（可选）。

运行：

```bash
CHROME_BIN=/path/to/chrome node e2e/playwright.mjs [baseUrl]       # 主流程 13 项（默认 http://127.0.0.1:4173）
CHROME_BIN=/path/to/chrome node e2e/scenarios.mjs                  # 扩展流程 9 项（含冻结桌面 / 重开一致 / 存档恢复 / 宽相对比）
CHROME_BIN=/path/to/chrome node e2e/undetermined.mjs               # 同刻双接触 → 未定暂停
CHROME_BIN=/path/to/chrome node e2e/paddle.mjs                     # 平移挡板 11 项（加速反射 / 近处先碰 / 关键时刻编辑 / 冻结预览）
```

本环境的实际结果：`13/13`、`9/9`、未定场景 `2 个候选 · 0 条自动判定 · 无报错`、平移挡板 `11/11`（对 preview 4173 与生产静态服务 4199 均通过）。

> 无 root 的环境若缺少 Chromium 系统库（如 `libatk-1.0.so.0`），可用
> `apt-get download` 取依赖 deb 后 `dpkg-deb -x` 解包到本地目录，再以
> `LD_LIBRARY_PATH=<rootfs>/usr/lib/x86_64-linux-gnu`、`NODE_PATH=<playwright 所在 node_modules>`
> 运行上述脚本，无需写入系统目录。
