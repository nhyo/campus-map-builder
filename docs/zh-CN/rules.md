# 路线规则

**简体中文** | [English](../en-US/rules.md)

源数据很少写明门是否开着、电梯到哪几层、两段走廊是否相通。`build` 用下面的规则补上这些空缺。每条都可以在 `routing` 里关掉，默认全部打开。

规则得出的连接在数据里标为 `inferred`，并写明依据和距离。规则是假设，不是事实：正式使用前请实地抽查。

## 项目规则

写在 `routing.projectRules`，打开的规则会写进 `manifest.json`。

| 开关 | 打开时 | 关掉时 |
|---|---|---|
| `openBothWays` | 所有连接都开放、双向可走 | 状态和方向为 `unknown`，除非来源写明 |
| `entranceAllFloors` | 入口通向本楼每一层，不需要刷卡 | 只通向它所在的楼层；不知道楼层时接最近的一层，并列入人工确认 |
| `walkFloorCodeChanges` | 线的端点相接而楼层编码不同时，当作相通 | 不连接，列入人工确认 |
| `joinGaps` | 相距不超过 `gapCandidateMeters`（5 米）的断开部分相连 | 不连接 |
| `verticalAllFloors` | 电梯和楼梯到达本楼每一层 | 只到数据写明的楼层 |
| `syntheticEntrances` | 没有入口的建筑，在轮廓离室外路最近处设一个推定入口 | 不设，这栋楼不能走室外路线 |
| `outdoorUnrestricted` | 室外路任何人、任何时间都可走 | 状态和方向为 `unknown` |
| `unknownAccessibilityAllowed` | 无障碍情况未知的连接，在“只走无障碍路线”时仍可走 | 不可走 |

最后一条只影响网站的规划选项和 manifest 里的说明，不改变数据。如果使用者依赖无障碍路线，而数据又不完整，建议关掉它。

另有 `routing.sameBuildingConnected`（默认 `true`）：同一栋楼里不相连的部分按最近的两点相连。它不写进 manifest，只记在相关的连接上。

关掉 `walkFloorCodeChanges` 后，`joinGaps` 也不会跨楼层编码连接。

```json
{
  "routing": {
    "projectRules": { "syntheticEntrances": false, "unknownAccessibilityAllowed": false },
    "sameBuildingConnected": false
  }
}
```

## 距离阈值

写在 `routing.thresholdsMeters`，单位是米。

| 键 | 默认 | 用途 |
|---|---:|---|
| `elevatorAttachMeters` | 3 | 电梯点接到通道线 |
| `elevatorClusterMeters` | 4 | 各层电梯点算作同一部电梯 |
| `accessibleElevatorMatchMeters` | 6 | 无障碍电梯与电梯点对应 |
| `stairClusterMeters` | 2 | 楼梯要素算作同一部楼梯 |
| `stairRouteMeters` | 10 | 楼梯接到通道线 |
| `verticalFloorLinkMeters` | 100 | 电梯、楼梯接到各层最近的节点 |
| `floorNameChangeMeters` | 5 | 楼层编码转换点的匹配 |
| `nonAdaMeters` | 2 | 非无障碍标记的匹配 |
| `accessibleConnectionMeters` | 4 | 无障碍连接的匹配 |
| `entranceNodeMeters` | 5 | 入口接到通道节点 |
| `entranceBuildingMeters` | 3 | 入口归属到建筑轮廓 |
| `entranceNearestMeters` | 15 | 入口离轮廓较远时，归属到最近的建筑（另一栋差不多近时不归属） |
| `entranceOutdoorMeters` | 40 | 入口接到室外路 |
| `syntheticEntranceOutdoorMeters` | 200 | 推定入口接到室外路 |
| `gapCandidateMeters` | 5 | `joinGaps` 连接的最大间隔 |
| `wayfindingAttachMeters` | 3 | 导向标识的匹配 |
| `infoLabelMeters` | 10 | 说明文字的匹配 |
| `closureFullFraction` | 0.5 | 线段落在关闭区域内的比例达到多少算关闭（比例，不是米） |

`routing.snapEndpointsMeters`（默认 0，即关闭）把相距很近的线端点合并，适合绘制时没有对齐的数据。

## 时间估计

写在 `routing.estimates`，都不是官方数据。

| 键 | 默认 |
|---|---:|
| `walkingMetersPerSecond` | 1.2 |
| `stairsMetersPerSecond` | 0.6 |
| `stairsFixedSeconds` | 30 |
| `elevatorFixedSeconds` | 45 |
| `floorTransitionSeconds` | 5 |
| `sameBuildingFloorChangeSeconds` | 60 |
| `entranceFloorChangeSeconds` | 120 |
| `buildingConnectionSeconds` | 0 |

## 人工确认

`out/data/routing/manifest.json` 的 `needsManualReview` 列出规则无法判断的地方，主要是占位的楼层转换。报告里有数量。
