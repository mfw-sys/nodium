import type { TreeTableRow } from '../components/arc'
import type { Device, Group } from '../types'

export type DeviceTreeRow =
  | {
      kind: 'group'
      group: Group
      subgroupCount: number
      totalCount: number
      upCount: number
      warnCount: number
      downCount: number
      pausedCount: number
    }
  | {
      kind: 'device'
      device: Device
    }

export function isRootGroup(group: Group): boolean {
  return (group.parent_id ?? null) === null && group.name.toLowerCase() === 'root'
}

export function sortGroupsSibling(a: Group, b: Group): number {
  const aRoot = isRootGroup(a)
  const bRoot = isRootGroup(b)
  if (aRoot && !bRoot) return -1
  if (bRoot && !aRoot) return 1
  return a.name.localeCompare(b.name)
}

/** Collect a group id plus all nested descendant group ids for circular checks and delete counts. */
export function collectDescendantGroupIds(groups: Group[], rootGroupId: number): Set<number> {
  const childrenByParent = new Map<number, number[]>()
  for (const g of groups) {
    if (g.parent_id != null) {
      const list = childrenByParent.get(g.parent_id) ?? []
      list.push(g.id)
      childrenByParent.set(g.parent_id, list)
    }
  }
  const visited = new Set<number>()
  const stack = [rootGroupId]
  while (stack.length > 0) {
    const curr = stack.pop()!
    if (visited.has(curr)) continue
    visited.add(curr)
    const kids = childrenByParent.get(curr)
    if (kids) {
      for (const kid of kids) stack.push(kid)
    }
  }
  return visited
}

/** Return groups in depth-first hierarchical order with computed full_path and depth fallback. */
export function orderGroupsHierarchically(groups: Group[]): Group[] {
  const normalized = groups.map(g => ({
    ...g,
    id: Number(g.id),
    parent_id: g.parent_id != null ? Number(g.parent_id) : null,
  }))
  const byId = new Map(normalized.map(g => [g.id, g]))
  const childrenByParent = new Map<number | null, Group[]>()

  for (const g of normalized) {
    const pid = g.parent_id != null && byId.has(g.parent_id) ? g.parent_id : null
    const list = childrenByParent.get(pid) ?? []
    list.push(g)
    childrenByParent.set(pid, list)
  }
  for (const list of childrenByParent.values()) {
    list.sort(sortGroupsSibling)
  }

  const ordered: Group[] = []
  const visited = new Set<number>()

  const walk = (parentId: number | null, parentPath: string, depth: number) => {
    const siblings = childrenByParent.get(parentId) ?? []
    for (const g of siblings) {
      if (visited.has(g.id)) continue
      visited.add(g.id)
      const computedPath = parentPath ? `${parentPath} / ${g.name}` : g.name
      ordered.push({
        ...g,
        parent_id: parentId,
        full_path: g.full_path ?? computedPath,
        depth: g.depth ?? depth,
      })
      walk(g.id, g.full_path ?? computedPath, depth + 1)
    }
  }

  walk(null, '', 0)
  return ordered
}

interface BuildNodeResult {
  row: TreeTableRow<DeviceTreeRow> | null
  allDevicesInSubtree: Device[]
  subgroupCount: number
  matched: boolean
  autoExpandIds: string[]
}

export function buildGroupDeviceTree(params: {
  groups: Group[]
  devices: Device[]
  search: string
  groupFilter: string
  pruneEmptyGroups?: boolean
}): {
  rows: TreeTableRow<DeviceTreeRow>[]
  searchAutoExpandIds: string[]
  orderedGroups: Group[]
  rootGroup: Group | null
} {
  const orderedGroups = orderGroupsHierarchically(params.groups)
  const rootGroup = orderedGroups.find(isRootGroup) ?? null
  const groupById = new Map(orderedGroups.map(g => [g.id, g]))
  const childrenByParent = new Map<number | null, Group[]>()
  const devicesByGroup = new Map<number, Device[]>()

  for (const g of orderedGroups) {
    const pid = g.parent_id != null && groupById.has(g.parent_id) ? g.parent_id : null
    const list = childrenByParent.get(pid) ?? []
    list.push(g)
    childrenByParent.set(pid, list)
    devicesByGroup.set(g.id, [])
  }
  for (const list of childrenByParent.values()) {
    list.sort(sortGroupsSibling)
  }

  const fallbackGroupId = rootGroup?.id ?? orderedGroups[0]?.id
  for (const d of params.devices) {
    const targetGroupId = groupById.has(d.group_id) ? d.group_id : fallbackGroupId
    if (targetGroupId === undefined) continue
    devicesByGroup.get(targetGroupId)?.push(d)
  }
  for (const list of devicesByGroup.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name))
  }

  const qLower = params.search.trim().toLowerCase()
  const visitedGroupIds = new Set<number>()

  const buildNode = (group: Group, forceIncludeDescendants: boolean): BuildNodeResult => {
    if (visitedGroupIds.has(group.id)) {
      return {
        row: null,
        allDevicesInSubtree: [],
        subgroupCount: 0,
        matched: false,
        autoExpandIds: [],
      }
    }
    visitedGroupIds.add(group.id)

    const groupSelfMatch =
      !qLower ||
      group.name.toLowerCase().includes(qLower) ||
      (group.full_path ?? '').toLowerCase().includes(qLower)
    const includeSubtreeByParentMatch = forceIncludeDescendants || groupSelfMatch

    const directChildrenGroups = childrenByParent.get(group.id) ?? []
    const childResults = directChildrenGroups.map(child =>
      buildNode(child, includeSubtreeByParentMatch),
    )

    const directDevices = devicesByGroup.get(group.id) ?? []
    const allDevicesInSubtree: Device[] = [...directDevices]
    for (const c of childResults) {
      allDevicesInSubtree.push(...c.allDevicesInSubtree)
    }

    // Bottom-up status & count rollup across all direct + descendant devices
    let upCount = 0
    let warnCount = 0
    let downCount = 0
    let pausedCount = 0

    for (const dev of allDevicesInSubtree) {
      if (!dev.is_active) {
        pausedCount += 1
      } else if (dev.last_status === 'UP') {
        upCount += 1
      } else if (dev.last_status === 'WARN') {
        warnCount += 1
      } else if (dev.last_status === 'DOWN') {
        downCount += 1
      }
    }

    const totalSubgroups = childResults.reduce((acc, c) => acc + 1 + c.subgroupCount, 0)

    // Filter direct devices & child group nodes when search is active
    const visibleDirectDevices = !qLower || includeSubtreeByParentMatch
      ? directDevices
      : directDevices.filter(
          d =>
            d.name.toLowerCase().includes(qLower) ||
            d.ip_address.toLowerCase().includes(qLower),
        )

    const visibleChildGroupRows: TreeTableRow<DeviceTreeRow>[] = []
    const descendantAutoExpand: string[] = []
    for (const c of childResults) {
      if (c.row && (c.matched || includeSubtreeByParentMatch)) {
        visibleChildGroupRows.push(c.row)
        descendantAutoExpand.push(...c.autoExpandIds)
      }
    }

    const deviceLeafRows: TreeTableRow<DeviceTreeRow>[] = visibleDirectDevices.map(device => ({
      id: `device-${device.id}`,
      data: { kind: 'device', device },
    }))

    const childrenRows = [...visibleChildGroupRows, ...deviceLeafRows]
    const matched = params.pruneEmptyGroups
      ? childrenRows.length > 0
      : !qLower || groupSelfMatch || childrenRows.length > 0

    const row: TreeTableRow<DeviceTreeRow> = {
      id: `group-${group.id}`,
      data: {
        kind: 'group',
        group,
        subgroupCount: totalSubgroups,
        totalCount: allDevicesInSubtree.length,
        upCount,
        warnCount,
        downCount,
        pausedCount,
      },
      children: childrenRows,
    }

    const autoExpandIds: string[] = []
    if ((qLower || params.pruneEmptyGroups) && childrenRows.length > 0) {
      autoExpandIds.push(`group-${group.id}`, ...descendantAutoExpand)
    }

    return {
      row,
      allDevicesInSubtree,
      subgroupCount: totalSubgroups,
      matched,
      autoExpandIds,
    }
  }

  const filterGid = params.groupFilter ? Number(params.groupFilter) : null
  const startingGroups =
    filterGid !== null && groupById.has(filterGid)
      ? [groupById.get(filterGid)!]
      : (childrenByParent.get(null) ?? [])

  const rows: TreeTableRow<DeviceTreeRow>[] = []
  const searchAutoExpandIds: string[] = []
  for (const g of startingGroups) {
    const res = buildNode(g, false)
    if (res.row && res.matched) {
      rows.push(res.row)
      searchAutoExpandIds.push(...res.autoExpandIds)
    }
  }

  return { rows, searchAutoExpandIds, orderedGroups, rootGroup }
}
