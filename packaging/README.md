# AIZE 内测版使用教程

## 系统与安装

- 支持 64 位 Windows 10/11。
- 支持英文原版 PVZ `1.0.0.1051`，程序名必须为 `PlantsVsZombies.exe`。
- 压缩包已经内置 Node.js 24、Python 3.11、RPZE 和全部依赖，不需要联网、Conda、pip、管理员权限或 Visual Studio。
- 完整解压后双击 `Install-AIZE.bat`。这是免安装启动器，不会写注册表、复制到系统目录或设置开机自启。

## 第一次使用

1. 浏览器打开 `http://127.0.0.1:1437`。
2. 在网页顶部点击“选择程序”，选择合法游戏目录中的 `PlantsVsZombies.exe`。
3. 单次执行前，用户需要自己打开 PVZ 并进入“我是僵尸无尽”。
4. 批量验证会根据保存的路径启动独立隐藏测试进程。

## 启动和停止

- 启动：双击 `app\Start-AIZE.bat`。
- 停止：双击 `app\Stop-AIZE.bat`。
- AIZE 运行时不要移动或删除解压目录。

## 数据与日志

- 数据库：`app\data\aize.db`
- PVZ 路径：`app\config\runtime.json`
- 日志：`app\logs\service.err.log`

## 导出阵解数据库

在页面阵型区域点击“导出数据库”，选择一个目录后，程序会生成单文件 SQLite 快照。导出文件包含当前全部已验证阵解，不包含执行历史，可直接发送给开发者进行数据整理。

请使用新版 Microsoft Edge 或 Google Chrome，目录选择需要浏览器的本地文件写入权限。

## 关于火绒等杀毒软件

AIZE 不包含下载器，也不会访问外网下载程序。Toolkit Native 后端需要使用 `WriteProcessMemory` 和 `CreateRemoteThread` 修改用户主动打开的 PVZ 游戏进程，以实现放置植物、放置僵尸和跳关。杀毒软件可能因此把 `aize_toolkit_bridge.exe` 归类为游戏修改器或进程注入工具。建议内测时同时提供源码和 `SHA256SUMS.txt` 供测试者核对，不建议关闭整个杀毒软件。
