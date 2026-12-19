# columbina-venue3D —— 哥伦比娅生日会 3D 会场（源码）

与 `columbina-venue/`（2D Phaser 会场）并列的第二套会场：**React 19 + three.js（WebGPU 路线）+ Vite 7**。
默认入口 `index.html`，构建产物 `dist/`。

> 本项目基于开源模板 **False Earth**（MomentChan）二次开发，模板原始说明见
> [`README-upstream-falseearth.md`](./README-upstream-falseearth.md)，许可证为 MIT（见 [`LICENSE`](./LICENSE)）。

---

## 1. 仓库里有什么 / 没有什么

| | 状态 | 体积 |
|---|---|---|
| 代码（`src/`、`packages/`、配置、`build/mmdCompat.js`、`tests/`） | ✅ 已入库 | 不含运行素材 |
| 运行时素材（`public/`） | ❌ **未入库** | 529 项基础素材，另需 29 项授权文件 |
| 构建时模型与贴图（`src/assets/` 和 `build/flightMesh.json`） | ❌ **未入库** | 7 文件 |
| `node_modules/`、`dist/`、`_logs/` | ❌ 不入库（`.gitignore` 已忽略前两项） | — |

**1.81 月亮船与星空月台**：向维护者索取 `columbina-venue3D-assets-v1.81.zip`（512,616,026 字节，536 项基础素材及 3 份交接文件）。SHA-256：`321587d095c9d6b09373b6ebf77ef86f59bcd6102562a0ffd2257d6c1f8e4152`。不要用 1.72 或旧 Release 代替。

三月女神模型（miHoYo/玉花了了）禁止二次分发、改造及商用，不包含在仓库和部署包内。按作者说明从仙渺见花处获取原版，保留读我、署名。**公开托管会直接暴露模型文件，未取得相应授权不可上线。** 列车、花海等同样有非商用限制，请核对随包说明。

在本目录解压，保持下面的相对位置，保留代码中的 `build/mmdCompat.js`：

```
columbina-venue3D/public/        ← zip 内 public/
columbina-venue3D/src/assets/    ← zip 内 src/assets/
columbina-venue3D/build/flightMesh.json  ← 风翼网格，构建和测试需要
```

---

## 2. 目录结构

```
columbina-venue3D/
├── index.html                 入口（当前：单页，挂载 src/index.jsx）
├── package.json               name: columbina-birthday-3d
├── pnpm-lock.yaml / pnpm-workspace.yaml
├── tsconfig.json              严格类型检查，覆盖 src 与 packages
├── vite.config.js             base "/"、https、port 5181、outDir dist
├── src/
│   ├── app/  components/  core/  ui/
│   ├── assets/                ← 需要从素材包解包
│   └── index.jsx / style.css
├── packages/three-core/       本地工作区包（WebGPUCanvas、PostFX、音频、输入…）
├── docs/                      场景架构说明
└── public/                     ← 需要从素材包解包
    ├── models/  columbina/  npc-textures/  mmd/  motion/
    ├── venue/  forest/  rail/  textures/  basis/
    └── audio/  sky/  fonts/  licenses/
```

---

## 3. 构建与本地预览

```bash
# 进入 columbina-venue3D 子目录，解压本版包后用 Node 24、pnpm 11.28.5：
node verify-assets.mjs --base
node verify-assets.mjs --import "已获授权的三套原件所在父目录"  # 已导入可跳过
node verify-assets.mjs  # 须通过 565/565 项
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
pnpm dev              # https://localhost:5181  （vite.config.js 开了 https）
pnpm build            # → dist/
pnpm preview
```

Three.js 和 `@types/three` 均为 r182。pnpm 工作区配置使 MMD 加载器与应用共享同版本声明；请保留配置和锁文件。`pnpm test` 也包含全工程类型回归。

⚠️ 资源使用 `/` 开头的绝对路径，`vite.config.js` 的 `base` 为 `/`。只将 `dist/` 内的文件部署到 **3D 独立 HTTPS 站点根**。不要覆盖主站、2D 或小游戏。详见包内《部署说明》。

---

## 4. 部署方式（当前采用方案 C，其余为历史讨论，不可直接使用）

### 方案 A（历史）：站点根之外 + nginx alias

```
/www/venue3d/
├── releases/20261019-0700/     每次发布一个新目录
└── current -> releases/20261019-0700/
```

```nginx
location /venue3D/ {
    alias /www/venue3d/current/;
}
```

- **不影响 2D**：`scripts/deploy.ps1` 是整目录原子切换站点根，这个目录在站点根之外，永远碰不到。
- **回滚**：`ln -sfn` 指回上一个 release，秒级。
- **目录本身不需要改代码**——但 URL 前缀是 `/venue3D/`，`base` 仍是 `/` 会 404，需要：

  ```js
  // vite.config.js
  base: "/venue3D/",
  ```

  还需将 `/models/...`、`/venue/...` 等所有绝对路径改成对应子路径并重新验证。

### 方案 B：放进主站仓库的 `public/venue3D/`

- 优点：跟 2D 一样由 `deploy.ps1` 自动带上，无需 nginx 改动。
- 缺点：**仓库 +393 MB**；每次构建 `dist` 都会把它打进 tgz，部署包与线上备份各翻一倍。
- 同样要改 `base: "/venue3D/"` 与所有绝对资源路径。

### 方案 C：挂二级域名 `3d.columbina520.com`（零代码改动）

- 不改 `base` 或资源路径，直接把 `dist/` 作为该站点根。
- 需要：一个 DNS 记录 + 一个 nginx server 块 + 一张证书（acme.sh 已在本机跑，加一个域名即可）。

---

## 5. 为什么素材不直接进 git

- 大体积二进制会显著增加克隆及历史版本存储成本；
- 仓库是 public，素材进了就等于公开可下载。

**以下为首版历史记录，不能据此公开分发新版素材。**

1. **服务器独立目录**（方案 A）——素材只上传一次，代码更新只传几 MB；
2. **GitHub Release 附件**——打一个 `assets-v1.zip`，clone 后下载解包，有版本号、不进 git 历史；
3. **线下传输**——网盘/微信直接发。

> **仅供旧版本归档：方案 2（GitHub Release 附件，2026-10-19）。当前请使用第 1 节的独立包。**
>
> - 下载：<https://github.com/aethna/columbina-birthday-web/releases/tag/venue3d-assets-v1>
> - 文件：`columbina-venue3D-assets-v1.zip`（306,110,433 字节 / 291.9 MB，zip 内 421 个条目）
> - SHA256：`C5CE9F16E2AD57425556AF4260323213D313AB09822D1FB41BAC24181857AC06`
> - 解压位置：解到 `columbina-venue3D/` 下即可（zip 内就是 `public/` 与 `src/assets/`）
> - 校验：`sha256sum columbina-venue3D-assets-v1.zip` 应与上面一致
>
> 旧包缺少列车、风翼和新贴图，无法构建 1.72。

1.81 的逐文件校验清单与脚本随部署包提供，不要提交至公开库。

---

## 6. 已知注意事项

- `vite.config.js` 里 `server.https: true`、`port: 5181`、`strictPort: true`，本地必须走 https。
- `dist/` 里有 `_headers`（Cloudflare Pages/Netlify 语法）——**宝塔 nginx 不认**，CSP 等响应头要在 nginx 里 `add_header`。
- 本项目**没有任何 CI**；线上更新仍然要有人跑构建/上传。
- 代码注释里保留了开发期的中文记录（含本机路径、迭代笔记），不影响运行；如果希望对外干净，我们可以另做一次注释清理。

---

## 7. 更新范围

本目录是独立 WebGPU 会场。构建和预览均在本目录内执行，不要将产物覆盖到主站、小游戏或 2D 会场。
