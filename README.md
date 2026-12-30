# NEXKIT 合并版 v3.1.0 · 一个 Worker、一个后台、一个页面

## v3.1.0 变更（热修复：退出登录显示 Forbidden）

退出接口原来只接受带同源 Origin 头的 POST，直接打开
/admin/logout 或浏览器/代理没带 Origin 头就返回英文
Forbidden。现在 GET 打开即清除登录并跳回登录页，后台
「退出登录」改为普通链接；POST 仍做跨站校验，拦截时显示
中文提示页。登录提交同样放宽缺失 Origin（跨站仍拦截），
避免退出后登不回来。不用跑 SQL、不用改 Secret。

## v3.0.0 变更（大厂风高端重设计：从 v2.7 升级只覆盖代码，不用跑 SQL、不用改 Secret）

借鉴 Carter 提供的开源仓库的设计模式，全部用原生 CSS/JS
实现，不引入 React/ECharts 等大包（国内直连慢，体积优先）：
magicui 的渐变按钮光泽与卡片辉光、radix 的焦点环与无障碍
规范、motion 的弹簧动效与页签滑动指示器、react-dropzone
的拖拽虚线框、echarts 风格的渐变面积平滑趋势图、anime.js
式数字滚动、cmdk 的 Ctrl/Cmd+K 命令面板、react-toggle-
dark-mode 的太阳/月亮动画开关。

- **设计系统**：蓝紫渐变（配 NX logo）+ 墨蓝文字、圆角
  10/14/18/24、三层柔和阴影、毛玻璃顶栏（backdrop blur）。
  注意：浅色下顶栏由深藏青改为浅色玻璃。
- **深色模式**：顶栏太阳/月亮开关，首次跟随系统，之后记住
  选择；分享页与登录页跟随系统深浅色。
- **命令面板**：Ctrl/Cmd+K 搜资源（标题/编号/短码）回车
  打开详情，也可执行新增/同步/切页签等操作，↑↓ 选择。
- **动效**：卡片悬停上浮+封面放大、弹窗弹簧入场、统计
  数字滚动、骨架屏加载、趋势图渐变面积+描边入场；
  系统开启「减少动态效果」时自动关闭动画。
- **分享页/登录页**：渐变光晕背景 + 毛玻璃卡片，红线不变
  （无展示图、无免责声明、双盘并排、提取码自动填充、
  管理员不计统计）。
- 升级覆盖：`public/index.html`、`public/assets/app.js`、
  `public/assets/style.css`、`src/public.js`、`src/login.js`、
  `src/api.js`、`src/common.js`、`package.json`、`README.md`
  （tests/ 可选，含新增 v30.test.js）。包里没有
  `wrangler.toml`，整包拖拽安全。

## v2.7.0 变更（确认弹窗居中美化：从 v2.6 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **清零统计确认改成居中弹窗**：不再弹浏览器原生小窗口，
  改为页面正中间的卡片弹窗：红色警告图标、标题、说明
  （删除全部访问/打开/复制记录、资源短链不受影响、不可
  恢复），输入「清零」两个字后红色「清零统计」按钮才
  能点；点空白处或按 Esc 取消。
- **后台全部确认框统一美化**：归档、停用/启用、保存修改、
  重新生成渠道链接、删除资源、表单未保存放弃修改，全部
  从浏览器原生弹窗换成同风格居中弹窗（危险操作红色按钮，
  普通操作蓝色）；编辑弹窗的 ×/取消按钮现在也会先确认
  未保存修改，不会直接丢弃。
- 升级覆盖：`public/index.html`、`public/assets/app.js`、
  `public/assets/style.css`、`src/api.js`、`src/common.js`、
  `src/login.js`、`package.json`、`README.md`
  （tests/ 可选）。包里没有 `wrangler.toml`，整包拖拽安全。

## v2.6.0 变更（管理员打开不计统计 + 统计清零：从 v2.5 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **管理员测试不再污染统计**：只要浏览器处于管理员登录状态，
  打开任何分享页（卡片预览、详情预览、分享弹窗预览、直接粘贴
  短链接）以及点打开网盘 / 复制链接 / 加群 / 推广，全部不计入
  访问统计，服务端按登录会话判断，不用带预览参数。普通访客
  不受影响；只加 `?preview=1` 但没登录仍会计数。注意：用无痕
  窗口或没登录的浏览器/手机打开，系统认不出是管理员，会正常
  计数。
- **统计清零**：「分享与统计 → 数据统计」页底部新增红色
  「清零全部统计」按钮，双重确认（确认框 + 输入「清零」）后
  删除全部历史访问 / 打开 / 复制记录，统计从现在开始重新计数，
  每个资源的访问数据也一并归零。资源、短链接、渠道链接和
  分享设置不受影响；删除不可恢复。
- 升级覆盖：`src/public.js`、`src/pan-api.js`、`src/api.js`、
  `src/common.js`、`src/login.js`、`public/index.html`、
  `public/assets/app.js`、`package.json`、`README.md`
  （tests/ 可选）。包里没有 `wrangler.toml`，整包拖拽安全。

## v2.5.0 变更（分享页间距优化：从 v2.4 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **分享页网盘框不再拥挤**：去掉方形框约束，框内边距加大
  （桌面 24px、手机 16px），元素间距 14px；「打开 X App」
  主按钮整行加高（52px），「直接打开 ↗」和「复制链接」
  改为并排的半宽次按钮（44px），不再三行堆叠。双盘框
  间距 16px，卡片内边距加大；手机双列保留但更紧凑，
  按钮不贴边。单盘居中限宽。无展示图、无免责声明、
  提取码自动填充、打开计数等行为不变。
- 升级覆盖：`src/public.js`、`src/api.js`、`src/common.js`、
  `src/login.js`、`public/index.html`、`package.json`、
  `README.md`（tests/ 可选）。包里没有 `wrangler.toml`，
  整包拖拽安全。

## v2.4.0 变更（分类回下拉 + 封面粘贴上传 + 状态多选 + 复制文案 + 分享页去图：从 v2.3 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **资源分类回到下拉选框**：新增/编辑表单分类改回 `<select>`
  下拉（选项仍读飞书单选字段）；标签保持选择面板不变。
- **封面可复制粘贴上传**：编辑弹窗里 Ctrl+V 直接粘贴剪贴板
  图片作封面，也可把图片拖拽到封面区，或点击选择；粘贴时
  先点一下弹窗空白处（焦点在输入框里不会劫持文本粘贴）。
  三种来路都走同一条最长边 1200px JPEG 压缩后上传。
- **网盘链接状态改多选**：夸克正常/百度正常/夸克失效/
  百度失效/夸克待检查/百度待检查，点选切换，历史填写的
  状态会自动解析成已选。存储仍按「，」拼接文本与旧数据
  兼容；若飞书里该字段其实是单选/多选，保存时按真实
  字段类型转换写入，匹配不上的值跳过并提示。
- **详情弹窗封面 4:3**：封面按 4:3 比例裁切显示。
- **新增「复制文案」**：详情弹窗和分享弹窗都有，复制
  标题+简介+随机短链接，粘贴到平台就能直接发布；
  「复制发货文案」保留，两者分开标注。
- **分享页去掉展示图**：不再显示封面大图（页面更轻、
  国内打开更快），保留 Logo+标题和双盘并排方框；每盘
  新增「直接打开夸克/百度链接 ↗」按钮，新标签页直达
  网盘（带提取码，计入打开次数），与「打开 App」
  「复制链接」并列。链接预览图（og:image）保留，
  发到 X/微信仍有预览封面。
- **升级包不再含 `wrangler.toml`**：模板改名为
  `wrangler.toml.example`，整包拖进仓库也不会覆盖你已填
  真实 `database_id` 的配置。升级覆盖：
  `src/api.js`、`src/common.js`、`src/login.js`、
  `src/public.js`、`public/index.html`、
  `public/assets/app.js`、`public/assets/style.css`、
  `package.json`、`README.md`（`tests/` 可选，含新增
  v24.test.js）；不用跑 SQL、不用改 Secret。

## v2.3.0 变更（保存二分兜底 + 分类 chips + 弹窗硬锁定：从 v2.2 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **保存改二分兜底，核心修改必落地**：v2.2 只对选择字段报错
  做重试，若同时有别的字段被飞书拒绝（如「网盘链接状态」实际
  是单选、超链接格式、编号是公式字段、emoji 字段改名），整单
  仍会失败、飞书内容不变。现在保存先按飞书真实字段/选项校验
  （不存在的字段直接跳过，发布状态 🟢已发布 与表格选项
  已发布 自动对齐写入），写入被拒时逐组去掉可选字段重试：
  标签 → 发布状态 → 分类 → 网盘链接状态 → 封面，再试超链接
  格式变体，最后只写核心字段；成功后再逐组把能写的加回来。
  被跳过的字段和飞书错误码会明确显示在表单里（弹窗不关闭），
  不再静默丢失整次修改。
- **分类改横排 chips**：与标签同款样式，单选、点已选取消回
  未分类；标签框修复半宽问题（.wide 只对 label 生效的坑），
  与其他输入框两边对齐全宽。
- **弹窗滚动硬锁定**：背景页 position:fixed 固定（关闭恢复
  原滚动位置），鼠标在遮罩空白处滚轮/触摸滑动被直接拦截，
  不再带动后面的页面；弹窗内正常滚动。
- 升级覆盖：`src/api.js`、`src/feishu.js`、`src/common.js`、
  `src/login.js`、`public/index.html`、`public/assets/app.js`、
  `public/assets/style.css`、`package.json`、`README.md`
  （`tests/` 可选，含新增 v23.test.js）；**`wrangler.toml`
  不要覆盖**（保留你已填的 `database_id`）。部署后若保存
  仍有字段未写入，表单提示里带飞书错误码，截图发出来即可
  精确定位。

## v2.2.0 变更（保存修复 + 标签选择面板 + 弹窗滚动锁定：从 v2.1 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **修改保存不再被标签卡死**：根源是飞书多选字段拒绝不存在的
  选项时整单报错，旧版靠报错后重试、且重试仍可能被拒，编辑
  内容全部丢失。现在保存前先按飞书表格的真实选项校验：不存在
  的标签会被跳过并在提示里列出来，分类/发布状态不存在的选项
  按未设置保存，其余内容照常写入飞书并同步短链接。即使选项
  临时对不上，也有分级兜底保证编辑落地；其他飞书错误会中文
  提示具体原因，不再静默失败。
- **标签改选择面板**：新增/编辑资源时点标签框弹出面板，飞书
  已有标签以小标签形式按行排列（面板内滚动，不会无限向下
  延伸），点击选中/取消，已选标签显示在框里可点 × 移除；
  可搜索过滤，输入新标签按回车添加（飞书里没有该选项时会
  提醒，保存时跳过）。点面板外或按 Esc 只关面板不关弹窗。
- **弹窗滚动锁定**：打开详情/分享/编辑弹窗时背景页面固定
  不动，只有弹窗内容滚动；关闭后恢复。
- 升级覆盖：`src/api.js`、`src/feishu.js`、`src/common.js`、
  `src/login.js`、`public/index.html`、`public/assets/app.js`、
  `public/assets/style.css`、`package.json`、`README.md`
  （`tests/` 可选，含新增 v22.test.js）；**`wrangler.toml`
  不要覆盖**（保留你已填的 `database_id`）。

## v2.1.0 变更（取消资源缓存 + 弹窗标题修复：从 v2.0 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **取消分享页缓存**：按要求移除 v2.0 的分享页边缘 HTML 缓存
  （60 秒 + stale-while-revalidate）和站点设置 60 秒内存缓存。
  现在每次打开分享页都实时从数据库渲染，改标题、换网盘链接、
  改分享设置后**立即生效**，不用等缓存过期。访问计数恢复为
  服务端在打开页面时记一次（爬虫/预览不计、后台预览不计），
  页面不再发 beacon，不会重复计数。
- **还保留的缓存**（只缓存文件本身，不缓存资源内容）：静态
  资源（JS/CSS/Logo）一年 immutable + 版本号，升级自动换新；
  封面图片字节按 file_token 缓存，换封面自动失效。这两项是
  国内访问速度的主要保障，不影响内容实时性。
- **弹窗标题不再粘住**：详情/分享/编辑弹窗以前整个标题栏
  sticky 固定，滚动时标题压在封面缩略图上。现在只有右上角
  × 关闭按钮固定（白色圆形、始终可见可点），标题、封面和
  内容正常滚动。点空白关闭、Esc 关闭、编辑未保存确认不变。
- 升级覆盖：`src/public.js`、`src/data.js`、`src/common.js`、
  `src/api.js`、`src/login.js`、`public/index.html`、
  `public/assets/style.css`、`package.json`、`README.md`
  （`tests/` 可选，含新增 v21.test.js）；**`wrangler.toml`
  不要覆盖**（保留你已填的 `database_id`）。

## v2.0.0 变更（性能包：从 v1.9 升级只覆盖代码，不用跑 SQL、不用改 Secret）

背景：国内直连慢、开代理快。根源是 Cloudflare 免费版在中国大陆
**没有节点**，直连流量要绕道境外节点（常见香港/日本/新加坡，
拥堵时更远）；代理出口离境外节点近，所以快。这一层免费方案
改不了，本版做的是把「字节数 × 往返次数」压到最低，让慢链路
少受罪，尤其是访客打开的分享页。实测优化前：分享页 HTML 约
3KB（压缩后），但封面原图可达 **3MB**（1672px PNG 只显示
600px 宽），Logo 56KB，后台 JS/CSS 每次访问都要重新校验。

- **分享页边缘缓存**：渲染好的分享页在 Cloudflare 边缘缓存
  60 秒（+300 秒 stale-while-revalidate），重复访问不再走
  Worker+D1。访问计数改由页面自己发 beacon 上报
  （`POST ?action=view`），缓存命中/未命中都只记一次，不重复；
  爬虫/链接预览的 User-Agent 不再计入访问。代价：无 JS 的
  客户端不计访问（更接近真实访客）；改标题/链接/设置后，
  已缓存的分享页最多约 60 秒后更新。打开/复制/加群计数不变。
- **封面瘦身**：分享页请求 800px 宽变体、后台网格 480px、
  详情 800px（`?w=` 参数）。Worker 会尝试 Cloudflare 边缘
  缩放（需在后台开启 Images → Transformations，见下）；
  未开启时自动回退原图，行为与旧版一致。另外后台上传封面时
  先在浏览器压缩到最长边 1200px、JPEG 约 100–200KB 再存
  飞书，新封面从源头变小。已有大封面建议重新上传一次。
- **静态资源长缓存**：`/assets/*` 一年 immutable 缓存，页面
  引用带 `?v=2.0.0` 版本号，升级自动换新；重复打开后台
  不再为 JS/CSS/Logo 发网络请求。Logo 56KB→4.8KB、
  apple-touch-icon 30KB→5KB、favicon 6.3KB→2.3KB
  （160px 量化 PNG，显示尺寸 30–76px 足够清晰）。
- **减少往返**：分享页零外部 CSS/JS（内联），预连接
  pan.quark.cn / pan.baidu.com（点「打开」省握手），
  Link preload 封面与 Logo（配合 Early Hints 更佳），
  站点设置内存缓存 60 秒（保存时立即失效），分享页数据库
  查询合并为一查别名 + 并行查资源/链接。
- 升级覆盖：`worker.js`、`src/common.js`、`src/data.js`、
  `src/feishu.js`、`src/public.js`、`src/api.js`、
  `src/pan-api.js`、`src/login.js`、`public/_headers`、
  `public/index.html`、`public/assets/app.js`、
  `public/assets/logo.png`、`public/assets/favicon.png`、
  `public/assets/apple-touch-icon.png`、`package.json`、
  `README.md`（`tests/` 可选，含新增 v20.test.js）；
  **`wrangler.toml` 不要覆盖**（保留你已填的 `database_id`）。

### 国内访问慢怎么办（诚实版）

先在 Cloudflare 后台把免费开关打开（域名 nexk.top 下）：
**Speed → Optimization** 里开启 HTTP/3 (with QUIC)、0-RTT
Connection Resumption、Early Hints；**Caching → Configuration**
确认 Caching Level 为 Standard、Brotli 开启；
**Images → Transformations** 开启后封面自动缩放才生效
（免费额度每月 5000 次唯一变换，本站用量远低于此）。
Polish 是付费功能，免费版没有，不用找。

方案按成本排序：
1. **本版优化（免费）**：字节和往返压到最低，慢链路下
   分享页首屏主要剩封面一张图。治标不治本，绕道还在。
2. **换域名/优选 IP（不推荐折腾）**：所谓优选 IP 随时
   失效、可能违反服务条款，维护成本高，不建议。
3. **Argo Smart Routing（约 $5/月起）**：优化 Cloudflare
   内部回源路径，对「国内入境到境外节点」这一段帮助有限，
   性价比低，先别买。
4. **国内服务器 + ICP 备案 / Cloudflare 中国网络**：
   真正的大陆节点。Cloudflare 中国网络是企业版+备案，
   成本高；自建国内服务器要备案、维护和迁移，适合以后
   做大再考虑。

## v1.9.0 变更（从 v1.8 升级覆盖代码 + 新增 2 个 Secret，不用跑 SQL）

- **后台新增「免费额度」标签**（顶栏第 4 个，`#usage`）：一页看清
  Cloudflare 免费版用量占比——你所有网站共用一份额度。今日额度
  （Workers 请求、D1 读/写行数、KV 读/写/删/列表，UTC 0 点重置=
  北京时间早上 8 点，页面显示距重置还剩多久）和本月额度（R2 图床
  存储、A/B 类操作、D1 存储）都是进度条：已用/免费限额+百分比，
  绿色正常、70% 以上黄色、90% 以上红色。还有今日每个 Worker 的
  请求排行（看哪个站最吃额度）、近 30 天请求趋势、每个 R2 存储桶
  的占用和操作次数。数据 5 分钟缓存，刷新按钮最快 1 分钟一次。
- **超量后果不同，页面有提醒**：R2 超量会**开始扣费**；Workers /
  D1 / KV 超量是**报错停服**到重置，不扣费。图床存储最值得盯。
- **需要新增 2 个 Secret 才能用**（没加时标签页会显示中文步骤）：
  1. Cloudflare 后台右上角头像 → My Profile → API Tokens →
     Create Token → Create Custom Token，权限加
     **Account · Account Analytics · Read**（想看 D1 存储再加
     **Account · D1 · Read**，可选），创建后复制 Token。
  2. Account ID 在 Cloudflare 后台首页右侧栏复制。
  3. Worker（nexkit）→ Settings → Variables and Secrets，新增
     Secret：`CF_API_TOKEN`（刚复制的 Token）、`CF_ACCOUNT_ID`
     （Account ID），保存后等部署生效再刷新标签页。
  Token 是只读权限，只存在 Cloudflare 里，不会发到浏览器，
  不要把 Token 发给任何人。
- 免费限额口径（Workers Free，账户级共享）：Workers 请求
  10 万次/天；D1 读 500 万行/天、写 10 万行/天、存储 5GB；
  KV 读 10 万/天、写/删/列表各 1000/天；R2 存储 10GB·月、
  A 类操作 100 万次/月、B 类操作 1000 万次/月。R2 存储条按
  当前占用估算（免费额度实际按 GB·月计）。Pages 构建次数未纳入。
- 升级覆盖：`src/usage.js`（新增）、`src/api.js`、
  `public/index.html`、`public/assets/app.js`、
  `public/assets/style.css`、`package.json`、`README.md`
  （`tests/` 可选）；**`wrangler.toml` 不要覆盖**
  （保留你已填的 `database_id`）。

## v1.8.0 变更（从 v1.7 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **短链接改为随机短码**：主短链不再用资源编号，改为 8 位随机字符
  （如 `nex.nexk.top/r/k7x9p2qm`，避开 0/o/1/l 等易混字符，生成时
  查重复）。部署后打开后台或点同步，旧资源会自动换成随机短链；
  新建资源直接随机。渠道链接新生成的也是随机短码。
- **旧编号链接永远可用**：以前发出去的 `nex.nexk.top/r/VES-00018`
  这种编号链接不会失效，打开还是同一个资源，访问统计和随机短链
  合并计算。详情和分享弹窗里同时显示随机短链和「旧编号链接
  （仍可用）」。后台搜索框搜编号、标题、随机短码都能找到资源。
- **单资源访问数据**：点开任意资源详情，新增「📊 访问数据」面板——
  总访问/总打开、今日、昨日、近7天、近30天、最近1小时（实时）、
  打开夸克/百度、复制次数、最近访问时间，还有近14天访问 vs 打开
  小柱状图（北京时间）。弹窗开着每 30 秒自动刷新，也可手动刷新。
  数据统计页点热门资源也直接打开这个面板。
- **卡片精简**：卡片只保留封面、标题（两行）、编号+分类标签、
  短链接行、访问/打开次数、发布状态小圆点、分享链接和编辑按钮；
  简介、标签、夸克/百度按钮、复制发货文案、归档都移到点开卡片的
  详情弹窗里。标签字号统一，修复第一个标签字号不一致。复制发货
  文案现在带随机短链。
- 升级覆盖：`src/data.js`、`src/sync.js`、`src/api.js`、
  `src/pan-api.js`、`public/assets/app.js`、`public/assets/style.css`、
  `package.json`、`README.md`（`tests/` 可选）；
  **`wrangler.toml` 不要覆盖**（保留你已填的 `database_id`）。

## v1.7.0 变更（从 v1.6 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **短链接直接显示**：资源卡片、表格、详情弹窗都直接显示短链接
  （如 `nex.nexk.top/r/VES-00001`），带复制按钮和预览入口；还没生成
  的显示「未生成短链」+ 生成按钮，点一下就生成。
- **打开次数看得见**：卡片上显示「访问 N · 打开 N（今日打开 M）」，
  点这行跳到数据统计看板；详情弹窗显示访问、打开夸克、打开百度、
  复制、今日打开、最近打开时间。排序新增「按打开次数 / 按访问次数」。
- **换链接短链不变**：夸克/百度链接失效时，在编辑弹窗把新链接粘贴
  保存（或在飞书里改完点同步），短链接和各渠道链接都不变，之前发
  出去的短链打开的就是新链接，提取码自动跟新链接走，历史访问统计
  也保留。详情弹窗每个网盘旁有「换链接」按钮，点开直接定位到对应
  输入框；保存后会提示「短链接不变」。
- **链接失效醒目提示**：飞书「网盘链接状态」写了失效/过期/无效的
  资源，卡片显示红色「链接失效 · 需换新链接」徽标，详情里也有提示。
- 升级覆盖：`src/api.js`、`public/index.html`、`public/assets/app.js`、
  `public/assets/style.css`、`package.json`、`README.md`
  （`tests/` 可选）；**`wrangler.toml` 不要覆盖**
  （保留你已填的 `database_id`）。

## v1.6.0 变更（从 v1.5 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **数据统计图表看板**：「分享与统计 → 数据统计」改为直观图表——
  KPI 卡片（访问/打开/打开率/复制/独立访客/加群/推广）、访问 vs
  打开双线趋势图（今天/7 天/30 天，点或悬停看每天数值）、发布渠道
  环形占比图（次数+百分比）、热门资源横条（蓝=访问、橙=打开，点资源
  去编辑）、网盘打开分布（夸克 vs 百度）、访客设备/打开环境分布。
  纯 SVG/CSS，无外部图表库。
- **新增抖音渠道**：资源卡片「分享链接」、新建分享、编辑分享里都多了
  「抖音」渠道链接；已有资源下次生成分享链接或同步时自动补上，不用
  迁移。批量导入 CSV 新增「抖音渠道链接」列。发抖音时用抖音链接，
  后台「抖音打开排行」就能看到哪些资源被打开、夸克/百度各打开几次、
  最近打开时间。注意：直接发夸克/百度原链统计不到。
- **抖音 App 内打开识别**：通用链接被人在抖音 App 内点开时，系统按
  浏览器标识自动识别，在排行下方单独列为「识别来源」，与抖音渠道
  链接分开标注（微信内打开同理识别）。
- 升级覆盖：`src/data.js`、`src/pan-api.js`、`src/api.js`、
  `public/assets/app.js`、`public/assets/style.css`、`package.json`、
  `README.md`（`tests/` 可选）；**`wrangler.toml` 不要覆盖**
  （保留你已填的 `database_id`）。

## v1.5.0 变更（从 v1.4 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **一个页面后台**：资源管理、分享与统计、分享设置合并为 `/admin`
  单页三个主标签（`#resources` / `#pan` / `#settings`，统计为 `#stats`），
  不再跳转两个页面。原 Pan 后台全部功能搬入单页：工作台、 新建分享
  三步向导、分享资源列表/编辑（换链接、渠道短码生成/重新生成、停用、
  删除）、批量导入（含预览与 CSV 导出）、数据统计（今天/7 天/30 天、
  趋势、热门资源、渠道、设备）、分享设置。旧地址 `/admin/pan`
  （含 `?tab=` 参数）自动 303 跳到单页对应标签。
- **新增资源自动编号**：打开新增弹窗按现有编号最常见前缀的最大数字
  +1 预填（如 VES-00018 → VES-00019，保留补零），可手动修改；
  编号重复保存时中文报错。
- **必填星标对齐**：资源编号/资源名称的红色 * 与文字同行右侧对齐。
- **卡片任意位置打开详情**：点封面、标题、简介或空白处都展开详情
  （表格行同样）；按钮/链接保持原动作。
- **弹窗关闭更顺手**：详情/分享/编辑弹窗关闭 × 固定右上角不随滚动
  消失；点弹窗外空白关闭；Esc 关闭；编辑表单有未保存修改时点空白/Esc
  会先确认，不会静默丢失。
- 升级覆盖：`worker.js`、`src/api.js`、新增 `src/pan-api.js`、
  `public/index.html`、`public/assets/app.js`、`public/assets/style.css`、
  `package.json`、`README.md`（`tests/` 可选），并**删除**仓库里的
  `src/admin-pan.js`、`src/style.js`（功能已搬入单页，不再需要）；
  **`wrangler.toml` 不要覆盖**（保留你已填的 `database_id`）。

## v1.4.0 变更（从 v1.3 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **分类按钮更醒目**：菜单栏下方分类标签加深边框/文字、加大点击区，
  选中态更明显；顶部菜单栏 Logo 不再被右侧按钮挤出屏幕。
- **分享弹窗居中完整 + 生成更快**：弹窗修复左侧裁切；已同步资源生成
  分享链接不再回飞书重新拉取，直接用本地数据批量生成渠道短码，
  弹窗先打开、重复点击秒开（本地缓存）。
- **资源网格 4–5 列**：桌面宽屏每行 4 个、超宽 5 个，封面统一
  4:3 比例懒加载，不再跳版/裁切异常。
- **编辑/新增弹窗加宽**：桌面约 880px 双列整齐排版，保存按钮吸底；
  手机单列。
- **修复新增资源报 MultiSelectFieldConvFail**：标签里有飞书多选字段
  不存在的选项时，先保存其他内容并用中文提示哪些标签要先去飞书
  「标签」字段添加选项，不再显示英文错误码。
- **封面加载加速**：封面图走 Cloudflare 边缘缓存 + 浏览器长缓存
  （按 file_token 缓存，换封面自动失效），分享页封面优先加载；
  第一次打开仍需从飞书取一次原图，之后同封面基本秒开。
- 升级覆盖：`worker.js`、`src/api.js`、`src/feishu.js`、`src/sync.js`、
  `src/public.js`、`public/assets/app.js`、`public/assets/style.css`、
  `package.json`、`README.md`（`tests/` 可选）；
  **`wrangler.toml` 不要覆盖**（保留你已填的 `database_id`）。

## v1.3.0 变更（从 v1.2 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- **站点 Logo 换成 NX 图标**：后台顶栏、登录页、分享页品牌行、
  分享与统计页统一使用 `public/assets/logo.png`，浏览器标签页图标
  （favicon / apple-touch-icon）同步更换。
- **提取码自动填充**：分享页不再单独显示提取码和「复制提取码」按钮；
  「打开 App」和「复制链接」都自带 `?pwd=提取码`，打开网盘页面自动填充。
- **双盘左右并排**：两个及以上网盘时左右两列方形框并排显示
  （手机上保持两列紧凑排版），不用下滑就能看到全部；单盘仍居中整行。
- **后台改顶部菜单栏**：资源管理页去掉左侧边栏，改为顶部菜单栏
  （Logo + 全部资源/最近更新/已归档 + 同步/分享/退出），分类改为
  菜单栏下方横向滚动的标签行（带数量）；分享与统计页同样改顶部菜单栏。
- 升级覆盖：`worker.js`、`src/common.js`、`src/data.js`、`src/public.js`、
  `src/login.js`、`src/admin-pan.js`、`src/style.js`、`src/api.js`、
  `public/index.html`、`public/assets/style.css`、`package.json`、`README.md`，
  并新增 `public/assets/logo.png`、`public/assets/favicon.png`、
  `public/assets/apple-touch-icon.png`；**`wrangler.toml` 不要覆盖**
  （保留你已填的 `database_id`）。

## v1.2.0 变更（从 v1.1 升级只覆盖代码，不用跑 SQL、不用改 Secret）

- 打开站点根路径 `/` 直接跳转登录页（已登录则进后台），不再有中间页。
- 分享页卡片加宽（桌面最大 600px、内边距更宽松，手机仍自适应），
  夸克/百度网盘名称旁换成官方 logo 图片
  （`public/assets/quark-logo.png`、`public/assets/baidu-logo.png`），
  单盘/双盘页面一致。
- 升级只需覆盖 `worker.js`、`src/public.js`、`src/api.js`、
  `package.json`、`README.md` 并新增两个 logo 文件；
  **`wrangler.toml` 不要覆盖**（保留你已填的 `database_id`，
  确认 `[assets]` 段里有 `html_handling = "none"` 即可）。

## v1.1.0 变更（从 v1.0 升级只覆盖代码，不用再跑迁移）

- **同步改批量写入**：全量同步不再逐条查库（几百条资源时旧版要几千次串行
  D1 往返，容易超时并返回 HTML 错误页，前端提示“无法识别的响应”）。
  现在先一次性读入 D1 状态、在内存里规划全部写入，再用 `DB.batch`
  分批（100 条/批）执行；重复编号/重复 record_id 会警告并跳过，不会整批失败。
- **新增诊断接口** `GET /api/diagnostics`（需登录）：只返回布尔/计数，
  不含任何 Secret 值——飞书各配置是否已设置、飞书实际返回多少条、
  有编号/名称/夸克/百度各多少条、归档字段是否存在、D1 资源数、
  合并迁移列是否齐全。后台显示 0 条或同步失败时先打开它看。
- **所有 `/api/*` 错误都返回 JSON**（含 Worker 顶层异常），前端报错会带
  HTTP 状态码（如“服务器错误（HTTP 500），请查看 Worker 日志”）。
- 资源列表为 0 条时明确提示检查 `FEISHU_TABLE_ID` / `FEISHU_APP_TOKEN`
  是否指向正确表格；同步按钮有“同步中…”状态，完成后汇总新增/更新/
  停用/跳过/提示条数。

### 从 v1.0 升级到 v1.1.0

1. 把本包文件覆盖到 Pan 仓库根目录（保持 `src/`、`public/` 层级），
   **`wrangler.toml` 按下面第 3 步的要求确认 `[assets]` 段存在**，
   只保留你原来的 `name` 和 `database_id`。
2. 不需要执行任何新的 SQL（v1.0 的 `migration-merge.sql` 已足够）。
3. 部署后按下面「部署后先验证这两件事」检查，再登录点「同步飞书资源」。

把 **NEXKIT 资源管理**（飞书多维表格）和 **NEXKIT-Pan 分享页**（Worker + D1）
合并成一个 Cloudflare Worker 项目。部署到**现有 Pan Worker** 上，域名不变，
已经发出去的短链接全部继续可用。

## 架构

```
同一个域名（现有 Pan 域名）
├─ /admin               单页后台：资源管理 | 分享与统计 | 分享设置
├─ /admin/pan*          旧地址，303 跳到 /admin 对应标签
├─ /admin/login         统一登录（一次登录，两个后台通用）
├─ /api/*               飞书读写接口 + /api/sync 同步 + /api/share 生成短链
├─ /r/:短码             访客分享页（含旧短码、渠道短码、历史短码）
├─ /s/:id /baidu/:id …  旧路径分享页
└─ /cover/:编号         公开封面代理（读飞书附件，不暴露凭证）
```

**数据谁说了算：**

- **飞书多维表格 = 主数据源**：编号、名称、分类、标签、简介、封面、夸克/百度链接、发布状态、归档状态。
- **D1 = 分享层**：短链接、渠道短码、访问统计、站点设置，以及一份同步缓存（编号/分类/标签/封面 token 等）。
- 同步方向只有飞书 → D1。在资源管理里新建/编辑/归档/恢复后会自动同步单条；
  也可以随时点「同步飞书资源」全量同步。分享页的停用状态跟随飞书归档状态。
- 通用短码优先用资源编号，例如 `/r/VES-00015`；编号已被占用或格式不合规时改用随机短码，
  已生成的短码不会因为同步而改变。
- 在「分享与统计」里直接改已同步资源的名称/链接，下次同步会被飞书覆盖（编辑页有提示）；
  日常编辑请在「资源管理」里做。Pan 里原有、飞书里没有的资源不受同步影响。

## 部署步骤（已有 Pan 线上环境）

> 前提：线上 Pan 已是 v3.1.1（已执行过 `migration-v31.sql`，有 `site_settings` 表）。
> 飞书表格本身不需要任何改动。

1. **备份 D1**：Cloudflare → 存储与数据库 → D1 → Pan 绑定的数据库 → 导出备份。
   （或 `npx wrangler d1 export nexkit-pan --remote --output=backup-before-merge.sql`）
2. **执行合并迁移**：在同一个数据库的 Console 里粘贴执行 `migration-merge.sql` 全部内容。
   它只给 `resources` 表加同步字段和索引，不动已有资源、短链和统计。
   某句报 `duplicate column` 就跳过那句继续，不要整份重跑。
3. **准备配置（最容易出错的一步）**：`wrangler.toml` 里**必须**有本包的
   `[assets]` 段（`directory = "./public"`、`binding = "ASSETS"` 和
   `run_worker_first` 路由列表）和 `[vars]` 段；只能保留你原来的
   `name` 和 `database_id`（把占位符换成现有 Pan Worker 的数据库 ID，
   Worker → Settings → Bindings → DB 里能看到）。
   ⚠️ 不要整份保留旧 Pan 的 `wrangler.toml`——旧文件没有 `[assets]`，
   部署后 `/assets/app.js` 和 `/api/*` 会全部 404，后台就是个空壳。
4. **设置 Secrets**（Worker → Settings → Variables and Secrets，加密类型）：
   - 已有不用动：`ADMIN_PASSWORD`（登录密码）、`VISITOR_SECRET`（统计用）
   - 新增（从原 NEXKIT Pages 项目里抄过来）：`FEISHU_APP_ID`、`FEISHU_APP_SECRET`、
     `FEISHU_TABLE_ID`，以及 `FEISHU_APP_TOKEN` 或 `FEISHU_WIKI_NODE_TOKEN`（二选一，原来用哪个抄哪个）
   - `FEISHU_ARCHIVE_FIELD` 已在 `wrangler.toml` 的 vars 里写为 `NEXKIT状态`，
     如果你的归档字段不叫这个名字，改成实际字段名。
   - 登录密码也兼容 `NEXKIT_PASSWORD`（没设 `ADMIN_PASSWORD` 时自动用它）；
     `SESSION_SECRET` 合并版不再需要。
   - 可选（「免费额度」标签用）：`CF_API_TOKEN`（只读 Token，
     Account Analytics · Read）、`CF_ACCOUNT_ID`，建法见上方
     v1.9.0 变更；不加也不影响其他功能，标签页会显示配置步骤。
5. **上传代码**：把本包全部文件上传到 **Pan 的 GitHub 仓库**根目录（保持 `src/`、`public/` 层级），
   提交后等 Cloudflare 自动部署；或本地 `npx wrangler deploy`。
   **注意：部署目标是现有 Pan Worker，不要新建 Worker，也不要传到 NEXKIT 的
   Pages 仓库**，否则短链接域名会变、后台接口也对不上。
   如果你用自定义域名，确认自定义域名和 workers.dev 指向的是同一个 Worker。
6. **部署后先验证这两件事**（不用登录，在浏览器直接打开）：
   - `https://你的域名/assets/app.js` 应返回 **200** 且内容是 JS 代码；
   - `https://你的域名/api/me` 未登录时应返回 **JSON**（401，内容类似
     `{"error":"未登录"}`）。
   如果任何一个返回 **404 的 HTML 页面**，说明合并版代码/配置没有部署到
   这个域名对应的 Worker（常见原因：`wrangler.toml` 缺 `[assets]` 段、
   文件传错了仓库、自定义域名和 workers.dev 不是同一个部署）。
   **先停下来修部署，不要继续查飞书配置。**
7. **首次使用**：打开 `https://你的域名/admin` 登录（账号 admin + 原 Pan 密码）→
   点「同步飞书资源」→ 看到同步完成提示后，抽查：
   - 一条旧短链接还能打开、统计还在
   - 一条双盘资源的卡片点「分享链接」，通用链接是 `/r/编号`，渠道链接齐全
   - 新建一个测试资源 → 分享页能打开 → 归档 → 分享页变“暂时无法访问” → 恢复 → 正常
8. 验证无误后，原 NEXKIT 的 Pages 站点可以停用（先保留几天当回滚）。

全新安装（没有旧 Pan 数据库）：对空 D1 执行 `schema.sql`（不要再执行
`migration-v31.sql` / `migration-merge.sql`），其余步骤相同。

## 回滚

- 代码回滚：把 Pan 仓库恢复到合并前版本重新部署即可，短链接和统计不受影响。
- 数据库：`migration-merge.sql` 新增的列和索引留着无害，旧代码不会读它们，不用删。
- 飞书：合并版对飞书的写入和原 NEXKIT 完全一致（同一套字段白名单），回滚不需要处理飞书数据。

## 日常使用

- **发资源**：资源管理里建好资源（填双盘链接）→ 卡片点「分享链接」→ 通用链接已自动复制，
  弹窗里还有小红书/闲鱼/X/微信渠道链接，各平台发各自的，统计里能分清来源。
- **链接失效**：在资源管理里编辑换新链接保存，短链接不变，访客打开就是新链接。
- **下架资源**：归档即可，分享页自动停用；恢复后自动重新启用。
- **改加群/推广按钮**：「分享与统计 → 系统设置」，保存立即生效。
- **在飞书里直接改了数据**：回后台点一次「同步飞书资源」。

## 故障排查

### 后台能打开但资源是 0 条 / 点同步报错

1. 先做上面第 6 步的两项验证。`/assets/app.js` 或 `/api/me` 是 404 HTML
   → 部署问题（wrangler.toml 缺 `[assets]`、传错仓库、域名指向别的部署），
   修好部署再往下查。
2. 登录后在浏览器打开 `https://你的域名/api/diagnostics`，对照看：
   - `env` 里 `FEISHU_APP_ID` / `FEISHU_APP_SECRET` / `FEISHU_TABLE_ID`
     和 `FEISHU_APP_TOKEN`（或 `FEISHU_WIKI_NODE_TOKEN`）是否都是 `true`；
     有 `false` 就是 Secret 没加到这个 Worker 上。
   - `feishu.total` 是飞书实际返回条数。`total: 0` 且无 error →
     `FEISHU_TABLE_ID` / `FEISHU_APP_TOKEN` 指向了空表或错表；
     `feishu.error` 有内容 → 按报错查飞书应用权限/凭证。
   - `feishu.withCode/withTitle/withQuark/withBaidu` 明显少于 total →
     表格字段名和代码预期不一致（字段名见诊断里的 `feishu.fields`）。
   - `feishu.archiveFieldPresent: false` → `FEISHU_ARCHIVE_FIELD` 的值
     和飞书表里的归档字段名对不上，归档过滤可能把资源全过滤掉。
   - `d1.migrationMergeApplied: false` → `migration-merge.sql` 没在
     这个 Worker 绑定的 D1 上执行（或执行到了别的数据库）。
3. 同步仍失败：看提示里的 HTTP 状态码，再去 Cloudflare →
   Workers → 你的 Worker → Logs 看最新报错；把 `/api/diagnostics`
   的完整输出（不含任何 Secret 值，可放心转发）发给维护者。

## 本地测试

```bash
npm run check   # 所有 JS 语法检查
node --test     # 模拟 D1 + 模拟飞书的集成测试（不需要任何真实凭证）
```

测试覆盖：统一登录拦截、旧短码/旧路径、双盘分享页、同步建资源+编号短码、
归档停用、重复同步幂等、换链接保短码、渠道链接生成、公开封面代理、
API 新建自动同步、迁移脚本在 v3.1.1 表结构上保留旧数据；
v1.1.0 新增：300 条批量同步（断言分批 batch 写入、无逐条往返）、
重复编号/record_id 警告跳过、`/api/diagnostics` 形状与不泄漏 Secret、
`/api/*` 异常返回 JSON。

## 已知限制

- 未在真实 Cloudflare / 飞书环境做端到端验证（开发时没有可用凭证）；
  微信内打开、剪贴板兜底、手机布局沿用已上线 Pan 的实现，部署后请真机抽查。
- 同步是手动/写后触发，没有定时自动同步；只在飞书里改的数据需要点一次同步。
- 飞书里删除的记录同步时只报告、不自动删 D1 资源（防误删）；确认要下架请用归档。
- 真实网盘保存次数无法读取，统计只有访问/打开/复制/加群/推广点击。
- 登录仍是单密码，建议叠加 Cloudflare Access 或限流（`wrangler.toml` 里有可选的
  `LOGIN_LIMITER` 配置注释）。

## 验收清单

- [ ] `/admin` 未登录跳登录页，登录一次后资源管理和分享与统计都能进
- [ ] 旧短码、旧 `/s/` 路径、渠道短码抽查可打开，历史统计还在
- [ ] 未登录打开 `/assets/app.js` 返回 200 JS，`/api/me` 返回 JSON 401（不是 404 HTML）
- [ ] 点「同步飞书资源」完成，资源总数与飞书一致
- [ ] 双盘资源分享页：夸克+百度两区块、提取码、封面、无免责声明字样
- [ ] 卡片「分享链接」：通用链接 `/r/编号` 已复制，四个渠道链接可复制
- [ ] 新建资源后不手动同步，分享链接立即可用
- [ ] 编辑换网盘链接后，旧短链接打开的是新链接
- [ ] 归档后分享页“暂时无法访问”，恢复后正常
- [ ] 设置里改加群/推广文案，分享页立即生效
- [ ] 手机打开后台和分享页布局正常，微信里打开有浏览器提示
