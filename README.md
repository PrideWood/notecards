# NoteCards

NoteCards 是一个 Obsidian 桌面插件。它把当前 Markdown 笔记按分割线拆成定尺寸的 PNG 卡片，适合发布小红书知识类图文。

## 安装

1. 从 [GitHub Releases](https://github.com/PrideWood/notecards/releases/latest) 下载插件 ZIP 并解压。
2. 将解压后的 `notecards` 文件夹复制到 Vault 的 `.obsidian/plugins/`（如没有就新建），确认该文件夹中直接包含 `main.js`、`manifest.json` 和 `styles.css`。
3. 重启 Obsidian，进入「设置 → 第三方插件」，启用 NoteCards。若 Vault 开启了安全模式，需要先允许加载第三方插件。
4. 打开一份 Markdown 笔记，在命令面板运行 **NoteCards: 导出当前笔记为图片**。

## 分页与导出

- 用独立成行的 `---` 分页，建议分割线前后各留一个空行。YAML Frontmatter、代码块、Setext 标题中的短横线不分页。连续分割线不生成空白卡片。
- 用单独一段 `&nbsp;` 插入一个空白占位。要重复插入，实体之间留一个空行。
- 打开导出界面时读取当前编辑器。点击预览区域左侧或右侧的热区即可翻页。右侧可以调整宽高、对齐、字体、字号、行高、边距和颜色。背景及文字色号接受带或不带 `#` 的六位十六进制值。
- 「卡片主题」可切换「默认」和「备忘录风格」。备忘录风格使用透明底图标页眉和深色代码块。图标线条随背景明暗调整，页眉等比铺到靠近卡片两侧，宽幅输出使用高质量重采样。卡片样式与 Obsidian 主题隔离，切换会保留尺寸、字体、颜色等设置，所选主题也会自动记忆。
- 正文中独立成段的图片默认水平居中。打开「显示页码」可在卡片底部添加 `（1/10）` 格式的页码，预览和导出的 PNG 都会显示。开关默认关闭，排版设置会保留到下次使用。
- 默认 3:5（1080 × 1800 px）、白底、正文垂直居中。也可选 3:4、1:1 或自定义宽高（各 256–4096 px）。尺寸选择会记忆，短页也保持相同的导出尺寸。
- 「中文首行缩进」默认关闭。开启后，普通正文段落的首行缩进两个汉字宽度，仅作用于预览和导出。选择会记忆。
- 点击「导出当前页」或「导出全部」，选择本地文件夹。文件按 `笔记名-01.png`、`笔记名-02.png` 命名。同名文件不会被覆盖。
- 溢出页会提示并阻止导出。批量导出会先检查所有页面，发现溢出或图片加载失败时，整个批次不会写入。

支持标题、段落、强调、列表、引用、表格、行内代码、代码块、Obsidian 本地图片附件和 HTTP(S) 图片。预览显示 PNG，导出当前页时直接写入预览使用的 PNG。

## 开发与测试

工程基于 [Obsidian 官方 Sample Plugin](https://github.com/obsidianmd/obsidian-sample-plugin) 的 TypeScript 与 esbuild 结构。正文使用 `MarkdownRenderer`，CommonMark 解析器仅用于判断分页位置。通过 Flexbox 对齐整体正文，使用 Chromium 在设定的像素尺寸上生成 PNG。

```sh
npm ci
npm run build
npm test
```

`npm run dev` 会监听源码并重新生成 `main.js`。运行浏览器调试脚本需要 Node.js 22 或更高版本。

[测试笔记](fixtures/NoteCards%20测试笔记.md) 和 [测试图片](fixtures/notecards-test.png) 可以复制到临时 Vault。测试笔记包含三页，覆盖中英文、留白、表格、Setext 标题、代码块内分割线及本地与网络图片。

以下命令为 macOS 创建单独的配置和临时 Vault，并启动调试实例。请在项目根目录执行。

```sh
test_dir="$(mktemp -d /tmp/notecards-e2e.XXXXXX)"
mkdir -p "$test_dir/profile" "$test_dir/vault/.obsidian/plugins/notecards"
cp main.js manifest.json styles.css "$test_dir/vault/.obsidian/plugins/notecards/"
cp fixtures/* "$test_dir/vault/"
printf '["notecards"]\n' > "$test_dir/vault/.obsidian/community-plugins.json"
printf '{"updateDisabled":true,"vaults":{"0123456789abcdef":{"path":"%s/vault","ts":1,"open":true}}}\n' "$test_dir" > "$test_dir/profile/obsidian.json"
printf '临时测试目录：%s\n' "$test_dir"
/Applications/Obsidian.app/Contents/MacOS/Obsidian --user-data-dir="$test_dir/profile" --remote-debugging-port=9519
```

在另一终端执行 `node tests/desktop.mjs <临时测试目录> 9519`。脚本在真实 Obsidian 中检查编辑器取值、分页、图片加载、三种垂直对齐、PNG 尺寸、预览与单页文件的二进制一致性、批量导出和溢出提示。它会把目录选择结果指向临时目录。要单独验证系统目录选择窗口，可以在临时 Vault 中通过界面手动导出。结束后关闭临时 Obsidian 实例。

## 已知限制

- 已在 macOS 的 Obsidian 1.15.1 完成桌面自动化验收。测试脚本直接指定临时导出目录。Windows 和系统文件夹选择窗口仍待手动验收。
- 仅面向 macOS 和 Windows 桌面版。系统字体及中英文回退字体因机器而异。图片按导出设备上的字体排版。
- 网络图片需要原始地址在当时可访问，且能直接返回图片内容。需要登录的图片可能无法加载。动态嵌入、第三方插件的交互块和插件主题样式没有纳入验收范围。
- Markdown 语义按分页后的内容渲染。建议将分页线放在段落、列表和其他块之间。批量导出会先把所有 PNG 生成到内存，长笔记或高分辨率图片可能耗时较久。
