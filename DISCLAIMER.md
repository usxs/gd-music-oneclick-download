# 免责声明 · Disclaimer

**最后更新：2026-12-15**

本项目（`gd-music-oneclick-download`，以下简称“本脚本”或“本项目”）是一个开源的浏览器用户脚本（Userscript），旨在为个人用户提供更便捷的**浏览器端批量保存**体验。使用、安装、修改或分发本脚本前，请仔细阅读以下声明。一旦使用本脚本，即表示你已理解并同意本声明的全部内容。

## 1. 项目性质与独立性

- 本项目由 **StarSpace** 以个人身份开源维护，**与 GD 音乐台（music.gdstudio.xyz / music.gdstudio.org）及其运营方、关联公司没有任何隶属、合作、授权或认可关系**。
- 本脚本不是官方工具，也未经过站点官方审核。站点的一次改版、接口调整或风控策略变化，都可能导致脚本部分或全部失效。
- 本项目完全免费、开源，**不售卖、不收费、不提供任何付费下载服务，也不接受任何形式的“代下载”委托**。

## 2. 不提供任何音乐内容

- 本脚本**不提供、不存储、不托管、不分发、不代理任何音频、封面、歌词或元数据内容**，仓库中也不包含任何受版权保护的媒体文件。
- 脚本的全部行为都发生在使用者自己的浏览器中：它仅在你主动点击后，按顺序调用目标站点页面已经公开加载的下载能力，把结果保存到你自己的设备上。
- 所有音乐作品、录音录像制品、封面图片、歌词及其他内容的著作权、邻接权等相关权利，均归其各自的著作权人及权利人所有。

## 3. 合规使用义务

使用者承诺并保证：

1. 仅将本脚本用于**个人学习、技术研究或对自己已合法获得访问权限的内容进行个人备份**；
2. **不**将本脚本用于任何商业用途、二次分发、公开传播、批量采集、爬虫抓取、搭建镜像站/资源站或任何侵犯他人合法权益的用途；
3. **不**利用本脚本规避付费会员、版权保护措施或任何访问限制；
4. 遵守所在国家或地区的法律法规（包括但不限于《中华人民共和国著作权法》及适用的国际条约）、目标站点的服务条款与 robots 协议，以及你所用浏览器和脚本管理器的使用规范；
5. 自行确认你对所下载内容享有合法的使用权利，并对自己的使用行为独立承担全部责任。

## 4. 无担保声明

本脚本按**“原样”（AS IS）**提供，不附带任何明示或默示的担保，包括但不限于对适销性、特定用途适用性、不侵权、持续可用性、稳定性、安全性、准确性以及下载内容完整性的任何担保。

- 脚本依赖目标站点的页面全局变量、内部函数与接口（如 `musicList`、`rem`、`mkPlayer`、`ajaxUrl`、`ajaxPic`、`ajaxLyricBlob`、`MusicTag`、`saveAs` 等），这些内容随时可能变更或消失，作者不保证脚本持续可用。
- 音源可用性、音质、下载速度、文件完整性、标签/封面/歌词写入结果均取决于目标站点与第三方音源，作者无法控制，也不作任何保证。
- 脚本已在部分桌面浏览器（Chrome）和移动端窄屏布局下进行测试，但**不保证**在所有浏览器、浏览器版本、脚本管理器、操作系统或网络环境下均可正常工作。

## 5. 责任限制

在适用法律允许的最大范围内，作者及任何贡献者**均不对**因安装、使用、修改、分发或无法使用本脚本而产生的任何直接、间接、附带、特殊、惩戒性或后果性损害承担责任，包括但不限于：

- 数据丢失、文件损坏、下载失败或设备故障；
- 账号被限制、封禁或产生任何费用；
- 与第三方（包括站点运营方、版权权利人、网络服务提供商等）之间的任何争议、投诉、索赔或法律责任；
- 因违反所在地区法律法规或第三方条款而导致的任何处罚或损失。

如果你不理解或不同意上述任何一条，请立即停止使用并删除本脚本。

## 6. 第三方组件与许可范围

- 本仓库中的原创代码以 [MIT License](./LICENSE) 开源。**MIT 许可仅授予你使用本仓库原创代码的权利，并不构成对任何音乐作品、封面、歌词、目标站点服务或第三方脚本/库的授权。**
- 脚本运行时调用目标站点页面已加载的第三方代码（例如 `MusicTag`、`FileSaver.js` 等），这些组件不包含在本仓库中，其著作权与许可归各自作者所有。
- 目标站点的名称、标识、界面与内容的相关权利归其各自权利人所有；本文档中的提及仅用于说明兼容对象。

## 7. 通知与处理

本项目无意侵犯任何主体的合法权益。若你是相关权利人并认为本项目存在不当之处，或站点运营方希望调整/下架相关内容，请通过仓库的 [Issues](https://github.com/usxs/gd-music-oneclick-download/issues) 或 GitHub 主页联系作者，作者将在核实后及时处理（包括但不限于修改说明、移除相关链接或停止维护）。

---

**English Summary (for convenience only; the Chinese text prevails):** This is an unofficial, open-source userscript maintained by StarSpace and is not affiliated with or endorsed by GD Music (music.gdstudio.xyz / music.gdstudio.org). It hosts or distributes no audio, lyrics, covers or other media. It is provided "AS IS" without warranty of any kind, for personal study, research and backup use only. You are solely responsible for complying with copyright law, applicable regulations and the target site's terms of service. To the maximum extent permitted by law, the author assumes no liability for any direct or indirect loss arising from the use of or inability to use this project. The MIT License covers only the original code in this repository and grants no rights to any music, third-party services or third-party components.
