# Routing rules

[简体中文](../zh-CN/rules.md) | **English**

Source data rarely says whether a door is open, which floors an elevator serves or whether two hallways meet. `build` fills these gaps with the rules below. Each can be turned off in `routing`; all are on by default.

Connections made by a rule are marked `inferred` in the data, with their basis and distance. Rules are assumptions, not facts: check samples on site before relying on them.

## Project rules

Set in `routing.projectRules`. The rules that are on are written to `manifest.json`.

| Switch | On | Off |
|---|---|---|
| `openBothWays` | Every connection is open in both directions | Status and direction are `unknown` unless a source states them |
| `entranceAllFloors` | An entrance leads to every floor of its building, with no card needed | Only to its own floor; if that is unknown, to the nearest one, listed for review |
| `walkFloorCodeChanges` | Lines that meet with different floor codes are connected | Not connected; listed for review |
| `joinGaps` | Disconnected parts within `gapCandidateMeters` (5 m) are joined | Not joined |
| `verticalAllFloors` | Elevators and stairs serve every floor of their building | Only the floors the data states |
| `syntheticEntrances` | A building without an entrance gets an assumed one where its outline is closest to an outdoor way | None; the building has no outdoor routes |
| `outdoorUnrestricted` | Anyone may walk outdoor ways at any time | Status and direction are `unknown` |
| `unknownAccessibilityAllowed` | "Accessible route only" may use connections of unknown accessibility | It may not |

The last rule changes only the site's planner option and the text in the manifest, not the data. Turn it off if people depend on accessible routes and the data is incomplete.

There is also `routing.sameBuildingConnected` (default `true`): disconnected parts of one building are joined at their closest points. It is recorded on those connections, not in the manifest.

With `walkFloorCodeChanges` off, `joinGaps` does not join across floor codes either.

```json
{
  "routing": {
    "projectRules": { "syntheticEntrances": false, "unknownAccessibilityAllowed": false },
    "sameBuildingConnected": false
  }
}
```

## Distance thresholds

Set in `routing.thresholdsMeters`, in metres.

| Key | Default | Used for |
|---|---:|---|
| `elevatorAttachMeters` | 3 | Joining an elevator point to a network line |
| `elevatorClusterMeters` | 4 | Elevator points on several floors that are one elevator |
| `accessibleElevatorMatchMeters` | 6 | Matching accessible elevators to elevator points |
| `stairClusterMeters` | 2 | Stair features that are one staircase |
| `stairRouteMeters` | 10 | Joining stairs to a network line |
| `verticalFloorLinkMeters` | 100 | Joining elevators and stairs to the nearest node of each floor |
| `floorNameChangeMeters` | 5 | Matching points where the floor code changes |
| `nonAdaMeters` | 2 | Matching "not accessible" marks |
| `accessibleConnectionMeters` | 4 | Matching accessible connections |
| `entranceNodeMeters` | 5 | Joining an entrance to a hallway node |
| `entranceBuildingMeters` | 3 | Assigning an entrance to a building outline |
| `entranceNearestMeters` | 15 | Assigning an entrance further out to the closest building, unless another is about as close |
| `entranceOutdoorMeters` | 40 | Joining an entrance to an outdoor way |
| `syntheticEntranceOutdoorMeters` | 200 | Joining an assumed entrance to an outdoor way |
| `gapCandidateMeters` | 5 | Largest gap `joinGaps` closes |
| `wayfindingAttachMeters` | 3 | Matching wayfinding signs |
| `infoLabelMeters` | 10 | Matching notes |
| `closureFullFraction` | 0.5 | Share of a segment inside a closure from which it counts as closed (a share, not metres) |

`routing.snapEndpointsMeters` (default 0, off) merges line ends that nearly touch, for data drawn without snapping.

## Time estimates

Set in `routing.estimates`. None are official figures.

| Key | Default |
|---|---:|
| `walkingMetersPerSecond` | 1.2 |
| `stairsMetersPerSecond` | 0.6 |
| `stairsFixedSeconds` | 30 |
| `elevatorFixedSeconds` | 45 |
| `floorTransitionSeconds` | 5 |
| `sameBuildingFloorChangeSeconds` | 60 |
| `entranceFloorChangeSeconds` | 120 |
| `buildingConnectionSeconds` | 0 |

## Manual review

`needsManualReview` in `out/data/routing/manifest.json` lists what the rules cannot decide, mainly placeholder floor transitions. The report gives the count.
