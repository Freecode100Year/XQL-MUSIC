# XQL MUSIC

XQL MUSIC 是一个面向桌面、手机和平板电脑的多音源在线音乐播放器。项目使用 React、TypeScript 和 Web Audio API 构建，并通过 Cloudflare Pages 与 Pages Functions 部署。

- 在线网站：[https://mp3.freedom8964.com/](https://mp3.freedom8964.com/)
- GitHub 仓库：[https://github.com/Freecode100Year/XQL-MUSIC](https://github.com/Freecode100Year/XQL-MUSIC)
- Cloudflare Pages 备用地址：[https://lesou-music.pages.dev/](https://lesou-music.pages.dev/)

## 主要功能

- 聚合搜索：每页最多返回 60 首歌曲，支持按音源筛选与继续加载。
- 自动去掉短音频：时长低于 1 分钟的音频（片段、音效、试听）不会出现在搜索结果里；搜索时不提供时长的音源（Internet Archive、国会图书馆等）在载入音频时检查，不足 1 分钟就移出队列并播放下一首。
- 播放控制：播放、暂停、上一首、下一首、进度拖动、音量控制、播放队列、顺序播放、随机播放和单曲循环。
- 锁屏播放：通过 Media Session API 向手机和平板电脑的锁屏界面提供歌曲信息和播放控制。
- 收藏列表：使用 11 位数字用户名在当前浏览器注册收藏用户，可顺序或随机播放收藏歌曲。
- 双语界面：根据设备系统语言自动显示简体中文或英文。
- 响应式布局：适配桌面浏览器、手机和平板电脑。
- 歌词与下载：在音源提供相应数据时显示同步歌词或提供下载入口。

## 音源

当前搜索入口包括：

- 网易云音乐
- Audius
- ccMixter
- Internet Archive CC
- Openverse
- Jamendo CC（通过 Openverse 官方开放索引）
- Freesound CC 音频（通过 Openverse 官方开放索引）
- Wikimedia Commons
- Open.Audio CC0
- 美国国会图书馆 National Jukebox

“全网”搜索会并行查询可用音源、交错合并结果并去重。

Openverse（含 Jamendo、Freesound）和维基共享资源由访客的浏览器直接查询：这两家对服务器的匿名请求限得很紧，Cloudflare 的共用出口经常被拒；浏览器查不到时再经网站的 Functions 中转。Openverse 对每个匿名 IP 每天只给 10 次搜索，超过后当天搜不到。音源是否可搜索、播放或下载取决于上游服务、地区限制和曲目许可；开放授权曲目仍应以来源页面标注的许可为准。

## 自定义音源

侧栏的“自定义音源”页面只给网站主人用，要输入管理密码才能进入。在页面里填一个音乐接口的地址，再写明回复里歌名、歌手等字段在哪里，网站就会把它当成一个音源：搜索页多出一个标签，“全网”搜索也会带上它。

- 地址里可以用 `{keyword}`、`{page}`、`{limit}`、`{offset}`（搜索）和 `{id}`（播放、歌词）。支持 GET 和 POST（表单或 JSON 请求体），可以加请求头。
- 字段位置用点号写，例如 `data.list`、`al.picUrl`；`ar.*.name` 会把每个歌手名用“/”连起来。
- 播放地址可以直接来自搜索结果，也可以再请求一次接口取得；如果“结果位置”留空，就把这个地址本身当作音频。
- 编辑时可以先点“测试”看能不能搜到、能不能取到播放地址，搜不到时会显示对方回复的开头，方便对照着填。
- “导入 / 导出”可以把全部配置复制成 JSON 保存，或粘贴一份 JSON 直接替换。

配置保存在 Cloudflare KV（绑定名 `SOURCES`，见 `wrangler.toml`）。管理密码是 Pages 的加密变量 `ADMIN_PASSWORD`，不在代码里，修改方法：

```bash
npx wrangler pages secret put ADMIN_PASSWORD --project-name=lesou-music
```

音频经 `/api/custom` 中转，只转发网站自己签过名的地址，不会变成任何人都能用的公开代理。音源内容由网站主人自己负责。

## 音频功能

- 31 段图形均衡器与自动预衰减
- Apple Music、AirPods、哈曼 IE 及多种耳机品牌听感预设
- 耳机交叉馈送和音箱外放模式
- 2 声道 8D 虚拟环绕、立体声宽度、单声道兼容和左右平衡
- 夜间模式、齿音抑制、等响度补偿和 K 计权响度均衡
- 感知音量曲线、输入增益、切歌淡入淡出、超低频高通和削顶保护

为减少爆音和失真，音频处理链会自动保留余量，并在输出末端使用限制器。浏览器首次播放仍需要用户主动点击，这是移动浏览器的媒体播放规则。

## 技术栈

| 用途 | 技术 |
| --- | --- |
| 用户界面 | React 18、TypeScript |
| 构建 | Vite 6 |
| 样式 | Tailwind CSS、自定义 CSS |
| 音频处理 | Web Audio API、Media Session API |
| 服务端代理 | Cloudflare Pages Functions |
| 部署 | Cloudflare Pages |

## 本地开发

需要安装 Node.js 和 npm。

```bash
npm install
npm run dev
```

常用检查命令：

```bash
npm run build
npm run verify:audio
npm run verify:fixes
```

`verify:audio` 会计算音频处理链的频率响应，检查均衡器预衰减、交叉馈送、分频器求和和输出余量。

`verify:sources` 联网检查 Jamendo 和 Freesound 能否搜索、能否取到音频。

`verify:fixes` 不联网，检查音频代理只放行音频、逐跳校验重定向，分页参数与翻页游标、本地存储容错、缓存上限和多时间戳歌词，各音源的短音频过滤，以及自定义音源的配置检查、字段读取、签名中转和管理密码。

## 项目结构

```text
src/
├── audio/          # 高级音频处理、空间效果与参数
├── components/     # 页面、播放器、侧栏、均衡器与弹窗组件
├── hooks/          # 播放、搜索、歌词、收藏和均衡器逻辑
├── utils/          # 缓存、格式化与本地存储
├── App.tsx         # 应用组合与主要交互
├── config.ts       # API、音源及公共配置
└── i18n.tsx        # 中文和英文界面文本

functions/api/      # Cloudflare Pages Functions 音源与音频代理
shared/             # Functions 与浏览器共用：参数解析、音频转发安全检查、Openverse 与维基共享资源搜索、自定义音源
public/             # 网站图标与 PWA manifest
scripts/            # 音频链、代理与搜索的验证脚本
```

## 构建与部署

先生成生产文件：

```bash
npm run build
```

再部署到现有 Cloudflare Pages 项目：

```bash
npx wrangler pages deploy dist --project-name=lesou-music --branch=main
```

Cloudflare Pages 项目仍使用内部名称 `lesou-music`，这样可以保留现有域名绑定。GitHub 仓库的默认分支是 `master`，Cloudflare 的生产分支是 `main`。

## 数据与许可说明

- 收藏用户名和收藏列表仅保存在当前设备的浏览器本地存储中，不是云端账号系统。
- 本项目不托管第三方音乐版权；使用者应遵守曲目来源网站的条款、许可和当地法律。
- 仓库目前未附带单独的开源许可证文件。
