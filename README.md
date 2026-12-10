# 交院通 · 南昌交通学院 iOS 定制版

基于开源项目 `Hobson2233/hangyuantong`（MIT）精简改造的 **南昌交通学院 iOS 专用客户端**。

## 包含的功能（极简、无广告、无多余页面）

底部固定 **4 个标签页**：

1. **课表**：直连南昌交通学院正方新教务系统（`https://jw.ncjti.edu.cn/jwglxt`）
   - 支持**学号 + 密码 + 图形验证码**登录，以及**内置网页登录**兜底（自动同步 Cookie）
   - 周视图 / 日视图、跟手左右滑翻周、正在上课高亮、手动加课/隐藏课、导出 `.ics` 到 iPhone 日历
2. **学习通**：保留原版学习通查作业待办（手机号登录、自动扫描各科未交作业与截止时间，作业截止点自动标在课表上）
3. **生活（慧生活798 + 胖乖生活）**：
   - **胖乖生活 · 洗澡淋浴**：手机号短信登录（也支持粘贴 Token）、实时余额与积分、自动拉取常用淋浴设备 + 扫码/输编号添加设备、**一键开启淋浴**、实时淋浴计时条、洗完自动/手动结算账单、本地淋浴记录、手动签到
   - **慧生活798 · 直饮水**：手机号验证码登录、余额、设备列表与扫码添加、一键启停接水、消费记录、积分任务与兑换、支付宝充值拉起
4. **我的**：教务绑定/同步、学期开始日期与上课时间设置、账号管理、浅色/深色外观切换、清理缓存/数据

> 已移除原版中属于郑州航院的所有内容：郑航攻略 / 学校简介 / 地图 / 招生计划 / 智慧门户 / 校园公告 / 校历 / 空教室 / 笑联洗衣 / 郑航体育 / 遥测上报等。所有凭据仅保存在本机 iPhone 钥匙串中。

---

## 如何免费云端编译 iOS `.ipa` 并安装到 iPhone

本工程不含需要付费苹果开发者账号的能力（无 Push / App Groups / iCloud 等），可直接生成 **未签名 `.ipa`**，供 **SideStore / AltStore / TrollStore（巨魔）** 安装。

### 方式一：GitHub Actions（推荐，免费）

1. 在 GitHub 新建一个仓库（建议设为 **Private 私有仓库**）。
2. 把本目录所有文件推送到该仓库的 `main` 分支：
   ```bash
   git init
   git branch -M main
   git add .
   git commit -m "Initial NCJTI iOS app"
   git remote add origin https://github.com/<你的用户名>/<你的仓库名>.git
   git push -u origin main
   ```
3. 打开 GitHub 仓库顶部的 **Actions** 页面，等待 **Build iOS Unsigned IPA** 工作流自动运行完成（约 3~5 分钟；也可手动点 **Run workflow** 触发）。
4. 运行成功后，在页面底部 **Artifacts** 里下载 `JiaoYuanTong-iOS-unsigned-ipa`，解压即可得到 `JiaoYuanTong-1.0.0-unsigned.ipa`。

### 方式二：Codemagic（无需 GitHub，支持极狐 GitLab / Bitbucket 等）

1. 将代码推送到仓库，在 [codemagic.io](https://codemagic.io) 导入仓库。
2. Codemagic 会自动识别根目录下的 `codemagic.yaml`，点击 **Start new build**，选择 `ios-unsigned` 工作流即可产出未签名 `.ipa`。

### 安装到 iPhone

- **巨魔（TrollStore）**：直接用 AirDrop / 微信文件传输助手把 `.ipa` 发到 iPhone，选择「用 TrollStore 打开」即可永久安装，无需续签。
- **SideStore / AltStore**：把 `.ipa` 导入 SideStore 或 AltStore，用自己的免费 Apple ID 重签安装即可。

---

## 首次使用提示

- **教务系统课表**：进入「我的」，输入南昌交通学院教务学号、密码和图形验证码点「绑定并同步课表」；如果验证码一直不通过，也可以直接点下面的**「或直接打开教务网页登录」**，在弹出的教务页面里登完会自动返回并同步课表。
- **胖乖生活淋浴**：进入「生活」页，用手机号短信登录胖乖生活。如果常用设备里暂时没有显示你的宿舍淋浴头，先用右上角**扫码**或**手动输入编号**添加一次（或在官方胖乖生活里先用一次让它进入最近设备列表），之后就可以在本 App 里直接一键开始淋浴。
- **慧生活798 饮水**：进入「生活」页点「去登录」，按提示完成设备登录即可接水和查余额。
