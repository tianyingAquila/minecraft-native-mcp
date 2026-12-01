# Minecraft 直播扩展（可选）

先安装 Minecraft Native MCP 基础版。此包只增加“直播扩展”入口，启用游戏内鲸鱼、气泡、余额提示和直播绑定说明；不替代基础版，不接收直播评论。

安装：`dsh plugin --profile desktop add https://github.com/tianyingAquila/minecraft-native-mcp/releases/latest/download/dsh-minecraft-stream.tgz`，重新打开DSH。暂停游戏后，点Minecraft旁的“直播扩展”，控制台会显示直播选项。普通游玩无需安装此包。

鲸鱼与气泡已经画在游戏画面中，任意直播软件（OBS、抖音直播伴侣等）捕获 Minecraft 窗口即可，不必再叠绿幕；以直播伴侣为例，添加“游戏进程”，选当前 Minecraft Java 进程，按画布比例缩放。需要单独网页挂件时，用控制台的绿幕链接添加窗口捕获、裁剪标题栏并使用绿幕抠像；部分设备会在网页完全遮挡时停止刷新，优先使用游戏内绘制。推流和结束推流在所用直播软件里单独操作。

各软件的具体做法见仓库的直播说明。不要混用两个鲸鱼素材源。

返回普通游玩：暂停后在控制台点“关闭直播扩展”。卸载前也先关闭扩展，然后运行 `dsh plugin --profile desktop remove dsh-minecraft-stream`；保留基础版及存档。
