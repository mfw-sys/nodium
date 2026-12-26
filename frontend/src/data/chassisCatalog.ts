import type { ChassisTrafficSensorBrief, ChassisVendor } from '../types'

export type PhysicalPortType =
  | 'rj45'
  | 'sfp'
  | 'sfp_plus'
  | 'sfp28'
  | 'qsfp28'
  | 'combo'
  | 'shared_media'
  | 'mgmt'
  | 'console'
  | 'wireless'
  | 'usb'
  | 'dc_jack'
  | 'reset'
  | 'microsd'

export type ChassisFormFactor = 'desktop' | 'rack_1u' | 'rack_2u' | 'rack_4u' | 'rack_5u'
export type ChassisSurfaceTheme =
  | 'mt_white'
  | 'mt_black'
  | 'mt_silver'
  | 'fg_silver'
  | 'cisco_charcoal'
  | 'huawei_silver'
  | 'juniper_slate'
  | 'generic_dark'

export interface PhysicalPortSpec {
  id: string
  label: string
  type: PhysicalPortType
  speedLabel: string
  subLabel?: string
  row?: 1 | 2
  groupLabel?: string
  poeIn?: boolean
  matchAliases: string[]
}

export interface ChassisFrontLedSpec {
  id: string
  label: string
  linkedPortId?: string
  kind: 'pwr' | 'sys' | 'alm' | 'ha' | 'act' | 'port' | 'wlan'
}

export interface ChassisExpansionBaySpec {
  label: string
  widthUnits: number
}

export interface ChassisDatasheetSpecs {
  formFactor: string
  dimensionsMm: string
  processorAsic: string
  memoryStorage: string
  performance: string
  poeInfo: string
  powerSupply: string
  interfaceSummary: string[]
}

export interface ChassisSlotOption {
  id: string
  label: string
  shortLabel: string
}

export interface ChassisModularSlotSpec {
  slotKey: string
  label: string
  options: ChassisSlotOption[]
}

export interface ChassisModelSpec {
  id: string
  vendor: ChassisVendor
  name: string
  shortSummary: string
  rackUnits: number
  formFactor: ChassisFormFactor
  surfaceTheme: ChassisSurfaceTheme
  hasFrontRearViews: boolean
  frontLeds?: ChassisFrontLedSpec[]
  expansionBays?: ChassisExpansionBaySpec[]
  legacyPortAliases?: Record<string, string>
  defaultSlotModules?: Record<string, string>
  modularSlots?: ChassisModularSlotSpec[]
  datasheetSpecs: ChassisDatasheetSpecs
  hasLcd?: boolean
  hasTopLedStrip?: boolean
  hasNimBay?: boolean
  hasModeButton?: boolean
  ports: PhysicalPortSpec[]
}

export const JUNIPER_MX104_MIC_MODULES: ChassisSlotOption[] = [
  { id: 'mic_20x1ge_sfp', label: '20× 1GbE SFP MIC', shortLabel: '20× 1G SFP' },
  { id: 'mic_4x10ge_sfpp', label: '4× 10GbE SFP+ MIC', shortLabel: '4× 10G SFP+' },
  { id: 'mic_10x1ge_2x10ge', label: '2× 10GbE SFP+ + 10× 1GbE SFP MIC', shortLabel: '2×10G + 10×1G' },
  { id: 'blank', label: 'Empty MIC Filler Panel', shortLabel: 'BLANK' },
]

export const JUNIPER_MX240_MPC_MODULES: ChassisSlotOption[] = [
  { id: 'mpc_20x10ge_sfpp', label: 'MPC — 20× 10GbE SFP+', shortLabel: '20× 10G SFP+' },
  { id: 'mpc_4x100ge_8x10ge', label: 'MPC — 4× 100GbE QSFP28 + 8× 10GbE SFP+', shortLabel: '4×100G + 8×10G' },
  { id: 'mpc_24x1ge_4x10ge', label: 'MPC — 24× 1GbE SFP + 4× 10GbE SFP+', shortLabel: '24×1G + 4×10G' },
  { id: 'blank', label: 'Empty MPC Filler Panel', shortLabel: 'BLANK' },
]

function buildJuniperMx104Ports(slotModules?: Record<string, string>): PhysicalPortSpec[] {
  const slots: Record<string, string> = {
    mic_0_0: 'mic_4x10ge_sfpp',
    mic_0_1: 'mic_20x1ge_sfp',
    mic_1_0: 'mic_10x1ge_2x10ge',
    mic_1_1: 'blank',
    ...(slotModules || {}),
  }
  const ports: PhysicalPortSpec[] = [
    { id: 'fxp0', label: 'fxp0', type: 'mgmt', speedLabel: '1G', groupLabel: 'RE0/RE1', matchAliases: ['fxp0', 'em0', 'mgmt'] },
    { id: 'console', label: 'CON', type: 'console', speedLabel: 'Serial', matchAliases: [] },
    { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB', matchAliases: [] },
  ]

  const slotCoords: [string, number, number][] = [
    ['mic_0_0', 0, 0],
    ['mic_0_1', 0, 1],
    ['mic_1_0', 1, 0],
    ['mic_1_1', 1, 1],
  ]
  for (const [key, fpc, pic] of slotCoords) {
    const mod = slots[key]
    if (mod === 'mic_20x1ge_sfp') {
      for (let n = 0; n < 20; n++) {
        const name = `ge-${fpc}/${pic}/${n}`
        ports.push({
          id: name,
          label: `${n}`,
          type: 'sfp',
          speedLabel: '1G',
          row: n % 2 === 0 ? 1 : 2,
          groupLabel: key,
          matchAliases: [name],
        })
      }
    } else if (mod === 'mic_4x10ge_sfpp') {
      for (let n = 0; n < 4; n++) {
        const name = `xe-${fpc}/${pic}/${n}`
        ports.push({
          id: name,
          label: `xe-${n}`,
          type: 'sfp_plus',
          speedLabel: '10G',
          groupLabel: key,
          matchAliases: [name, `ge-${fpc}/${pic}/${n}`],
        })
      }
    } else if (mod === 'mic_10x1ge_2x10ge') {
      for (let n = 0; n < 2; n++) {
        const name = `xe-${fpc}/${pic}/${n}`
        ports.push({
          id: name,
          label: `xe-${n}`,
          type: 'sfp_plus',
          speedLabel: '10G',
          groupLabel: key,
          matchAliases: [name],
        })
      }
      for (let n = 2; n < 12; n++) {
        const name = `ge-${fpc}/${pic}/${n}`
        ports.push({
          id: name,
          label: `${n}`,
          type: 'sfp',
          speedLabel: '1G',
          row: n % 2 === 0 ? 1 : 2,
          groupLabel: key,
          matchAliases: [name],
        })
      }
    }
  }

  for (let n = 0; n < 4; n++) {
    const name = `xe-2/0/${n}`
    ports.push({
      id: name,
      label: `xe-2/0/${n}`,
      type: 'sfp_plus',
      speedLabel: '10G',
      groupLabel: 'FIXED 10G',
      matchAliases: [name, `ge-2/0/${n}`],
    })
  }
  return ports
}

function buildJuniperMx240Ports(slotModules?: Record<string, string>): PhysicalPortSpec[] {
  const slots = {
    fpc1: 'mpc_4x100ge_8x10ge',
    fpc2: 'mpc_20x10ge_sfpp',
    ...(slotModules || {}),
  }
  const ports: PhysicalPortSpec[] = [
    { id: 'fxp0', label: 'fxp0', type: 'mgmt', speedLabel: '1G', groupLabel: 'SCB0/RE0', matchAliases: ['fxp0', 'em0', 'mgmt'] },
    { id: 'console', label: 'CON', type: 'console', speedLabel: 'Serial', matchAliases: [] },
    { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB', matchAliases: [] },
  ]

  for (const [slotKey, fpc] of [['fpc1', 1], ['fpc2', 2]] as const) {
    const mod = slots[slotKey]
    if (mod === 'mpc_20x10ge_sfpp') {
      for (let pic = 0; pic <= 1; pic++) {
        for (let n = 0; n < 10; n++) {
          const name = `xe-${fpc}/${pic}/${n}`
          ports.push({
            id: name,
            label: `${pic}/${n}`,
            type: 'sfp_plus',
            speedLabel: '10G',
            row: n % 2 === 0 ? 1 : 2,
            groupLabel: slotKey,
            matchAliases: [name, `ge-${fpc}/${pic}/${n}`],
          })
        }
      }
    } else if (mod === 'mpc_4x100ge_8x10ge') {
      for (let n = 0; n < 4; n++) {
        const name = `et-${fpc}/0/${n}`
        ports.push({
          id: name,
          label: `et-0/${n}`,
          type: 'qsfp28',
          speedLabel: '100G',
          groupLabel: slotKey,
          matchAliases: [name, `xe-${fpc}/0/${n}`],
        })
      }
      for (let n = 0; n < 8; n++) {
        const name = `xe-${fpc}/1/${n}`
        ports.push({
          id: name,
          label: `xe-1/${n}`,
          type: 'sfp_plus',
          speedLabel: '10G',
          row: n % 2 === 0 ? 1 : 2,
          groupLabel: slotKey,
          matchAliases: [name, `ge-${fpc}/1/${n}`],
        })
      }
    } else if (mod === 'mpc_24x1ge_4x10ge') {
      for (let n = 0; n < 24; n++) {
        const name = `ge-${fpc}/0/${n}`
        ports.push({
          id: name,
          label: `${n}`,
          type: 'sfp',
          speedLabel: '1G',
          row: n % 2 === 0 ? 1 : 2,
          groupLabel: slotKey,
          matchAliases: [name],
        })
      }
      for (let n = 0; n < 4; n++) {
        const name = `xe-${fpc}/1/${n}`
        ports.push({
          id: name,
          label: `xe-1/${n}`,
          type: 'sfp_plus',
          speedLabel: '10G',
          row: n % 2 === 0 ? 1 : 2,
          groupLabel: slotKey,
          matchAliases: [name],
        })
      }
    }
  }
  return ports
}

function makeMikrotikEther(
  n: number,
  opts?: { row?: 1 | 2; groupLabel?: string; poeIn?: boolean; subLabel?: string },
): PhysicalPortSpec {
  return {
    id: `ether${n}`,
    label: `ether${n}`,
    type: 'rj45',
    speedLabel: '1G',
    subLabel: opts?.subLabel,
    row: opts?.row,
    groupLabel: opts?.groupLabel,
    poeIn: opts?.poeIn,
    matchAliases: [`ether${n}`, `eth${n}`],
  }
}

function makeFortiPort(
  id: string,
  label: string,
  type: PhysicalPortType,
  speedLabel: string,
  row?: 1 | 2,
  groupLabel?: string,
  extraAliases: string[] = [],
): PhysicalPortSpec {
  return {
    id,
    label,
    type,
    speedLabel,
    row,
    groupLabel,
    matchAliases: [id, label, ...extraAliases],
  }
}

function makeCiscoGi(
  prefix: string,
  num: number,
  row?: 1 | 2,
  groupLabel?: string,
  subLabel?: string,
): PhysicalPortSpec {
  const shortName = `Gi${prefix}${num}`
  const longName = `GigabitEthernet${prefix}${num}`
  return {
    id: shortName.toLowerCase(),
    label: shortName,
    type: 'rj45',
    speedLabel: '1G',
    subLabel,
    row,
    groupLabel,
    matchAliases: [shortName, longName],
  }
}

export const CHASSIS_CATALOG: ChassisModelSpec[] = [
  // ================= MIKROTIK (6 MODELS) =================
  {
    id: 'mikrotik_rb951ui_2hnd',
    vendor: 'mikrotik',
    name: 'MikroTik RB951Ui-2HnD (RouterOS)',
    shortSummary: '5x 10/100 Fast Ethernet (PoE In / PoE Out) · 2.4 GHz Wi-Fi · USB',
    rackUnits: 1,
    formFactor: 'desktop',
    surfaceTheme: 'mt_white',
    hasFrontRearViews: true,
    hasTopLedStrip: true,
    frontLeds: [
      { id: 'pwr', label: 'PWR', kind: 'pwr' },
      { id: 'act', label: 'ACT', kind: 'act' },
      { id: 'led1', label: '1', linkedPortId: 'ether1', kind: 'port' },
      { id: 'led2', label: '2', linkedPortId: 'ether2', kind: 'port' },
      { id: 'led3', label: '3', linkedPortId: 'ether3', kind: 'port' },
      { id: 'led4', label: '4', linkedPortId: 'ether4', kind: 'port' },
      { id: 'led5', label: '5', linkedPortId: 'ether5', kind: 'port' },
      { id: 'wlan', label: 'WLAN', linkedPortId: 'wlan1', kind: 'wlan' },
    ],
    datasheetSpecs: {
      formFactor: 'Desktop (Plastic Enclosure)',
      dimensionsMm: '113 × 138 × 29 mm',
      processorAsic: 'Qualcomm Atheros QCA9531 650 MHz (1-Core MIPSBE)',
      memoryStorage: '128 MB RAM · 128 MB NAND',
      performance: '2.4 GHz 802.11b/g/n Dual-Chain (1000 mW, 2.5 dBi)',
      poeInfo: 'Passive PoE-in (ether1, 8–30V) & Passive PoE-out up to 500 mA (ether5)',
      powerSupply: 'External DC Jack 8–30V (Max 7W)',
      interfaceSummary: [
        '5× 10/100 Mbps Fast Ethernet RJ45 (ether1 PoE-in, ether5 PoE-out)',
        '1× 2.4 GHz Dual-Chain Integrated Wireless (wlan1)',
        '1× USB 2.0 Type-A Port',
      ],
    },
    ports: [
      { id: 'dc_pwr', label: '8-30V', type: 'dc_jack', speedLabel: 'DC In', matchAliases: [] },
      { id: 'res', label: 'RES', type: 'reset', speedLabel: 'Reset', matchAliases: [] },
      { id: 'ether1', label: '1', type: 'rj45', speedLabel: '100M', subLabel: 'PoE in', poeIn: true, matchAliases: ['ether1'] },
      { id: 'ether2', label: '2', type: 'rj45', speedLabel: '100M', matchAliases: ['ether2'] },
      { id: 'ether3', label: '3', type: 'rj45', speedLabel: '100M', matchAliases: ['ether3'] },
      { id: 'ether4', label: '4', type: 'rj45', speedLabel: '100M', matchAliases: ['ether4'] },
      { id: 'ether5', label: '5', type: 'rj45', speedLabel: '100M', subLabel: 'PoE out', matchAliases: ['ether5'] },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 2.0', groupLabel: 'USB', matchAliases: [] },
      { id: 'wlan1', label: 'WLAN', type: 'wireless', speedLabel: '2.4G', groupLabel: 'WIRELESS', matchAliases: ['wlan1', 'wlan'] },
    ],
  },
  {
    id: 'mikrotik_hex_rb750gr3',
    vendor: 'mikrotik',
    name: 'MikroTik hEX (RB750Gr3)',
    shortSummary: '5x GE RJ45 · USB 2.0 · microSD (Compact Desktop)',
    rackUnits: 1,
    formFactor: 'desktop',
    surfaceTheme: 'mt_white',
    hasFrontRearViews: true,
    frontLeds: [
      { id: 'pwr', label: 'PWR', kind: 'pwr' },
      { id: 'usr', label: 'USR', kind: 'act' },
      { id: 'led1', label: '1', linkedPortId: 'ether1', kind: 'port' },
      { id: 'led2', label: '2', linkedPortId: 'ether2', kind: 'port' },
      { id: 'led3', label: '3', linkedPortId: 'ether3', kind: 'port' },
      { id: 'led4', label: '4', linkedPortId: 'ether4', kind: 'port' },
      { id: 'led5', label: '5', linkedPortId: 'ether5', kind: 'port' },
    ],
    datasheetSpecs: {
      formFactor: 'Desktop (Compact Plastic)',
      dimensionsMm: '113 × 89 × 28 mm',
      processorAsic: 'MediaTek MT7621A 880 MHz (2-Core / 4-Thread MMIPS)',
      memoryStorage: '256 MB RAM · 16 MB Flash',
      performance: 'IPsec Hardware Acceleration (~470 Mbps) · ~1.9 Gbps Routing',
      poeInfo: 'Passive PoE-in on ether1 (8–30V)',
      powerSupply: 'External DC Jack 8–30V (Max 5W)',
      interfaceSummary: [
        '5× 10/100/1000 Mbps Gigabit Ethernet RJ45 (ether1 PoE-in)',
        '1× USB 2.0 Type-A Port',
        '1× microSD Card Slot (The Dude storage)',
      ],
    },
    ports: [
      { id: 'dc_pwr', label: '8-30V', type: 'dc_jack', speedLabel: 'DC In', matchAliases: [] },
      { id: 'res', label: 'RES', type: 'reset', speedLabel: 'Reset', matchAliases: [] },
      makeMikrotikEther(1, { poeIn: true, subLabel: 'PoE in', groupLabel: 'POE IN' }),
      makeMikrotikEther(2),
      makeMikrotikEther(3),
      makeMikrotikEther(4),
      makeMikrotikEther(5),
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 2.0', matchAliases: [] },
      { id: 'microsd', label: 'SD', type: 'microsd', speedLabel: 'microSD', matchAliases: [] },
    ],
  },
  {
    id: 'mikrotik_rb4011igs',
    vendor: 'mikrotik',
    name: 'MikroTik RB4011iGS+RM',
    shortSummary: '10x GE RJ45 (PoE In/Out) + 1x 10G SFP+',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'mt_black',
    hasFrontRearViews: false,
    datasheetSpecs: {
      formFactor: '1U Rackmount (Matte Black Anodized Aluminum)',
      dimensionsMm: '228 × 120 × 30 mm (with 1U rack ears)',
      processorAsic: 'Annapurna Labs Alpine AL21400 1.4 GHz (4-Core ARM32)',
      memoryStorage: '1 GB RAM · 512 MB NAND',
      performance: 'IPsec Hardware Acceleration (~2.3 Gbps) · 2× 5 Gbps Switch Chips',
      poeInfo: 'PoE-in on ether1 (18–57V) & Passive PoE-out on ether10',
      powerSupply: 'Dual DC Jack 12–57V (Max 18W without PoE-out)',
      interfaceSummary: [
        '10× 1G Gigabit Ethernet RJ45 (2× 5-port switch groups)',
        '1× 10G SFP+ Cage (sfp-sfpplus1)',
        '1× Rear RJ45 Serial Console Port',
      ],
    },
    ports: [
      { id: 'res', label: 'RES', type: 'reset', speedLabel: 'Reset', matchAliases: [] },
      makeMikrotikEther(1, { poeIn: true, subLabel: 'PoE in', groupLabel: 'BANK A (1-5)' }),
      ...[2, 3, 4, 5].map(n => makeMikrotikEther(n, { groupLabel: 'BANK A (1-5)' })),
      ...[6, 7, 8, 9].map(n => makeMikrotikEther(n, { groupLabel: 'BANK B (6-10)' })),
      makeMikrotikEther(10, { subLabel: 'PoE out', groupLabel: 'BANK B (6-10)' }),
      {
        id: 'sfp-sfpplus1',
        label: 'SFP+',
        type: 'sfp_plus',
        speedLabel: '10G',
        groupLabel: 'UPLINK',
        matchAliases: ['sfp-sfpplus1', 'sfpplus1', 'sfp1'],
      },
    ],
  },
  {
    id: 'mikrotik_ccr1009',
    vendor: 'mikrotik',
    name: 'MikroTik CCR1009-7G-1C-1S+',
    shortSummary: '1x 10G SFP+ + 1x 1G Combo + 7x GE RJ45 + LCD',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'mt_silver',
    hasFrontRearViews: false,
    hasLcd: true,
    datasheetSpecs: {
      formFactor: '1U Rackmount (Brushed Aluminum + Color LCD)',
      dimensionsMm: '443 × 175 × 44 mm',
      processorAsic: 'Tilera TILE-Gx9 1.2 GHz (9-Core)',
      memoryStorage: '2 GB RAM · 128 MB NAND',
      performance: '18 Gbps Wire-Speed Routing · Hardware Encryption',
      poeInfo: 'Passive PoE-in on ether7 (18–57V)',
      powerSupply: 'Dual Redundant Internal AC PSU (100–240V)',
      interfaceSummary: [
        '1× 10G SFP+ Cage (sfp-sfpplus1)',
        '1× 1G Combo Port (RJ45 / SFP Shared Media — combo1)',
        '7× 1G Gigabit Ethernet RJ45 (ether7 PoE-in)',
        '1× RS232 DB9 Serial Console · 1× USB 2.0 · 1× microSD · Touchscreen LCD',
      ],
    },
    ports: [
      { id: 'microsd', label: 'SD', type: 'microsd', speedLabel: 'microSD', matchAliases: [] },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 2.0', matchAliases: [] },
      { id: 'console', label: 'RS232', type: 'console', speedLabel: 'DB9', matchAliases: [] },
      {
        id: 'sfp-sfpplus1',
        label: 'SFP+',
        type: 'sfp_plus',
        speedLabel: '10G',
        groupLabel: 'SFP+',
        matchAliases: ['sfp-sfpplus1', 'sfpplus1', 'sfp1'],
      },
      {
        id: 'combo1',
        label: 'Combo1',
        type: 'shared_media',
        speedLabel: '1G Combo',
        groupLabel: 'COMBO',
        matchAliases: ['combo1', 'ether8'],
      },
      ...[1, 2, 3, 4, 5, 6].map(n => makeMikrotikEther(n, { groupLabel: '1G ETHERNET' })),
      makeMikrotikEther(7, { poeIn: true, subLabel: 'PoE in', groupLabel: '1G ETHERNET' }),
      { id: 'res', label: 'RES', type: 'reset', speedLabel: 'Reset', matchAliases: [] },
    ],
  },
  {
    id: 'mikrotik_ccr1036_12g_4s',
    vendor: 'mikrotik',
    name: 'CCR1036-12G-4S (RouterOS)',
    shortSummary: '4x 1.25G SFP (2x2) + 12x GE RJ45 (3x4) + Color LCD + Dual PSU',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'mt_white',
    hasFrontRearViews: false,
    hasLcd: true,
    datasheetSpecs: {
      formFactor: '1U Rackmount',
      dimensionsMm: '443 × 193 × 44 mm (W × D × H)',
      processorAsic: 'Tilera TILE-Gx36 (TLR4-03680) 1.2 GHz · 36 Cores / 36 Threads',
      memoryStorage: '4 GB RAM (8 GB on EM) · 1 GB NAND · 1× M.2 PCIe x4 Slot',
      performance: '24–28.8 Mpps FastPath · Up to 16 Gbps Throughput · ~10 Gbps IPsec',
      poeInfo: 'None (No PoE-in / No PoE-out)',
      powerSupply: 'Dual Redundant Internal AC PSUs (2× 100–240V, Max 60 W) · 2× Fans',
      interfaceSummary: [
        '4× 1.25G SFP Cages with DDMI (sfp1–sfp4, 2×2 left bay)',
        '12× 10/100/1000 Gigabit Ethernet RJ45 (ether1–ether12, direct to CPU)',
        '1× RJ45 Serial Console, 1× Full-Size USB 2.0 Type-A (Power Reset), RES & MODE',
        'Color Touchscreen LCD · RouterOS License Level 6',
      ],
    },
    ports: [
      { id: 'sfp1', label: 'sfp1', type: 'sfp', speedLabel: '1G', row: 1, groupLabel: 'SFP (1-4)', matchAliases: ['sfp1'] },
      { id: 'sfp2', label: 'sfp2', type: 'sfp', speedLabel: '1G', row: 1, groupLabel: 'SFP (1-4)', matchAliases: ['sfp2'] },
      { id: 'sfp3', label: 'sfp3', type: 'sfp', speedLabel: '1G', row: 2, groupLabel: 'SFP (1-4)', matchAliases: ['sfp3'] },
      { id: 'sfp4', label: 'sfp4', type: 'sfp', speedLabel: '1G', row: 2, groupLabel: 'SFP (1-4)', matchAliases: ['sfp4'] },
      ...[1, 2, 3, 4].map(n => makeMikrotikEther(n, { groupLabel: 'ETH 1-4' })),
      ...[5, 6, 7, 8].map(n => makeMikrotikEther(n, { groupLabel: 'ETH 5-8' })),
      ...[9, 10, 11].map(n => makeMikrotikEther(n, { groupLabel: 'ETH 9-12' })),
      makeMikrotikEther(12, { subLabel: 'BOOT', groupLabel: 'ETH 9-12' }),
    ],
  },
  {
    id: 'mikrotik_ccr2004_16g_2s',
    vendor: 'mikrotik',
    name: 'MikroTik CCR2004-16G-2S+',
    shortSummary: '16x GE RJ45 (2x8) + 2x 10G SFP+ + RJ45 Console + USB',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'mt_white',
    hasFrontRearViews: false,
    datasheetSpecs: {
      formFactor: '1U Rackmount (Matte White Steel)',
      dimensionsMm: '443 × 210 × 44 mm',
      processorAsic: 'Annapurna Labs Alpine AL32400 1.7 GHz (4-Core ARM64)',
      memoryStorage: '4 GB DDR4 RAM · 128 MB NAND',
      performance: 'High Single-Core BGP & Routing · 2× 10G SFP+ Direct CPU Links',
      poeInfo: 'None',
      powerSupply: 'Dual Redundant Internal AC PSU (100–240V)',
      interfaceSummary: [
        '16× 1G Gigabit Ethernet RJ45 (2× 8-port banks)',
        '2× 10G SFP+ Cages (sfp-sfpplus1, sfp-sfpplus2)',
        '1× RJ45 Serial Console · 1× USB 3.0 Type-A',
      ],
    },
    ports: [
      { id: 'res', label: 'RES', type: 'reset', speedLabel: 'Reset', matchAliases: [] },
      { id: 'console', label: 'CON', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 3.0', matchAliases: [] },
      ...Array.from({ length: 16 }, (_, i) =>
        makeMikrotikEther(i + 1, {
          row: i % 2 === 0 ? 1 : 2,
          groupLabel: i < 8 ? '1-8' : '9-16',
        }),
      ),
      {
        id: 'sfp-sfpplus1',
        label: 'SFP+1',
        type: 'sfp_plus',
        speedLabel: '10G',
        row: 1,
        groupLabel: '10G SFP+',
        matchAliases: ['sfp-sfpplus1', 'sfpplus1'],
      },
      {
        id: 'sfp-sfpplus2',
        label: 'SFP+2',
        type: 'sfp_plus',
        speedLabel: '10G',
        row: 2,
        groupLabel: '10G SFP+',
        matchAliases: ['sfp-sfpplus2', 'sfpplus2'],
      },
    ],
  },
  {
    id: 'mikrotik_crs326_24g_2s',
    vendor: 'mikrotik',
    name: 'MikroTik CRS326-24G-2S+RM',
    shortSummary: '24x GE RJ45 (3x8) + 2x 10G SFP+',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'mt_white',
    hasFrontRearViews: false,
    datasheetSpecs: {
      formFactor: '1U Rackmount (Matte White Steel)',
      dimensionsMm: '443 × 144 × 44 mm',
      processorAsic: 'Marvell Prestera 98DX3236 800 MHz (ARM32, Dual Boot RouterOS/SwOS)',
      memoryStorage: '512 MB RAM · 16 MB Flash',
      performance: 'Non-Blocking 44 Gbps · Switching Capacity 88 Gbps · 65.5 Mpps',
      poeInfo: 'None',
      powerSupply: 'Internal/External DC 10–30V (Max 21W)',
      interfaceSummary: [
        '24× 1G Gigabit Ethernet RJ45 (3× 8-port banks)',
        '2× 10G SFP+ Cages (sfp-sfpplus1, sfp-sfpplus2)',
        '1× Rear RJ45 Serial Console Port',
      ],
    },
    ports: [
      { id: 'res', label: 'RES', type: 'reset', speedLabel: 'Reset', matchAliases: [] },
      ...Array.from({ length: 24 }, (_, i) =>
        makeMikrotikEther(i + 1, {
          row: i % 2 === 0 ? 1 : 2,
          groupLabel: i < 8 ? '1-8' : i < 16 ? '9-16' : '17-24',
        }),
      ),
      {
        id: 'sfp-sfpplus1',
        label: 'SFP+1',
        type: 'sfp_plus',
        speedLabel: '10G',
        row: 1,
        groupLabel: '10G SFP+',
        matchAliases: ['sfp-sfpplus1', 'sfpplus1'],
      },
      {
        id: 'sfp-sfpplus2',
        label: 'SFP+2',
        type: 'sfp_plus',
        speedLabel: '10G',
        row: 2,
        groupLabel: '10G SFP+',
        matchAliases: ['sfp-sfpplus2', 'sfpplus2'],
      },
    ],
  },

  // ================= FORTIGATE (5 MODELS) =================
  {
    id: 'fortigate_40f',
    vendor: 'fortigate',
    name: 'FortiGate 40F',
    shortSummary: '5x GE RJ45 (WAN, FortiLink A, 1–3 Internal) + Console + USB',
    rackUnits: 1,
    formFactor: 'desktop',
    surfaceTheme: 'fg_silver',
    hasFrontRearViews: true,
    frontLeds: [
      { id: 'pwr', label: 'PWR', kind: 'pwr' },
      { id: 'sta', label: 'STA', kind: 'sys' },
      { id: 'alm', label: 'ALM', kind: 'alm' },
      { id: 'ha', label: 'HA', kind: 'ha' },
      { id: 'led_wan', label: 'WAN', linkedPortId: 'wan', kind: 'port' },
      { id: 'led_a', label: 'A', linkedPortId: 'a', kind: 'port' },
      { id: 'led_1', label: '1', linkedPortId: 'lan1', kind: 'port' },
      { id: 'led_2', label: '2', linkedPortId: 'lan2', kind: 'port' },
      { id: 'led_3', label: '3', linkedPortId: 'lan3', kind: 'port' },
    ],
    datasheetSpecs: {
      formFactor: 'Desktop (Fanless Aluminum)',
      dimensionsMm: '38.5 × 216 × 160 mm',
      processorAsic: 'Fortinet SoC4 (SP4)',
      memoryStorage: '2 GB DRAM · Onboard Flash',
      performance: 'FW 5 Gbps · IPS 1 Gbps · NGFW 800 Mbps · Threat Prot. 600 Mbps',
      poeInfo: 'None',
      powerSupply: 'External DC 12V Single Adapter (Max 15W)',
      interfaceSummary: [
        '1× GE RJ45 WAN Port (wan)',
        '1× GE RJ45 FortiLink Port (a)',
        '3× GE RJ45 Internal Ports (1–3 / lan1–lan3)',
        '1× RJ45 Console · 1× USB 3.0',
      ],
    },
    ports: [
      { id: 'dc_pwr', label: '12V', type: 'dc_jack', speedLabel: 'DC In', matchAliases: [] },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 3.0', matchAliases: [] },
      { id: 'console', label: 'CONSOLE', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      makeFortiPort('wan', 'WAN', 'rj45', '1G', undefined, 'WAN', ['wan1']),
      makeFortiPort('a', 'A', 'rj45', '1G', undefined, 'FORTILINK'),
      makeFortiPort('lan1', '1', 'rj45', '1G', undefined, 'INTERNAL', ['internal1', 'port1']),
      makeFortiPort('lan2', '2', 'rj45', '1G', undefined, 'INTERNAL', ['internal2', 'port2']),
      makeFortiPort('lan3', '3', 'rj45', '1G', undefined, 'INTERNAL', ['internal3', 'port3']),
    ],
  },
  {
    id: 'fortigate_60f',
    vendor: 'fortigate',
    name: 'FortiGate 60F',
    shortSummary: '10x GE RJ45 (DMZ, WAN1-2, FortiLink A-B, 1-5 Internal)',
    rackUnits: 1,
    formFactor: 'desktop',
    surfaceTheme: 'fg_silver',
    hasFrontRearViews: true,
    frontLeds: [
      { id: 'pwr', label: 'PWR', kind: 'pwr' },
      { id: 'sta', label: 'STA', kind: 'sys' },
      { id: 'alm', label: 'ALM', kind: 'alm' },
      { id: 'ha', label: 'HA', kind: 'ha' },
      { id: 'led_dmz', label: 'DMZ', linkedPortId: 'dmz', kind: 'port' },
      { id: 'led_w1', label: 'WAN1', linkedPortId: 'wan1', kind: 'port' },
      { id: 'led_w2', label: 'WAN2', linkedPortId: 'wan2', kind: 'port' },
      { id: 'led_a', label: 'A', linkedPortId: 'a', kind: 'port' },
      { id: 'led_b', label: 'B', linkedPortId: 'b', kind: 'port' },
      { id: 'led_1', label: '1', linkedPortId: 'internal1', kind: 'port' },
      { id: 'led_2', label: '2', linkedPortId: 'internal2', kind: 'port' },
      { id: 'led_3', label: '3', linkedPortId: 'internal3', kind: 'port' },
      { id: 'led_4', label: '4', linkedPortId: 'internal4', kind: 'port' },
      { id: 'led_5', label: '5', linkedPortId: 'internal5', kind: 'port' },
    ],
    datasheetSpecs: {
      formFactor: 'Desktop (Fanless Aluminum)',
      dimensionsMm: '38.5 × 216 × 160 mm',
      processorAsic: 'Fortinet SoC4 (SP4)',
      memoryStorage: '2 GB DRAM · Onboard Flash',
      performance: 'FW 10 Gbps · IPS 1.4 Gbps · NGFW 1 Gbps · Threat Prot. 700 Mbps',
      poeInfo: 'None',
      powerSupply: 'External DC 12V Adapter (Max 18.7W)',
      interfaceSummary: [
        '2× GE RJ45 WAN (wan1, wan2) + 1× GE RJ45 DMZ (dmz)',
        '2× GE RJ45 FortiLink Ports (a, b)',
        '5× GE RJ45 Internal Ports (internal1–internal5)',
        '1× RJ45 Console · 1× USB 3.0',
      ],
    },
    ports: [
      { id: 'dc_pwr', label: '12V', type: 'dc_jack', speedLabel: 'DC In', matchAliases: [] },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 3.0', matchAliases: [] },
      { id: 'console', label: 'CONSOLE', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      makeFortiPort('dmz', 'DMZ', 'rj45', '1G', undefined, 'DMZ'),
      makeFortiPort('wan1', 'WAN1', 'rj45', '1G', undefined, 'WAN'),
      makeFortiPort('wan2', 'WAN2', 'rj45', '1G', undefined, 'WAN'),
      makeFortiPort('a', 'A', 'rj45', '1G', undefined, 'FORTILINK'),
      makeFortiPort('b', 'B', 'rj45', '1G', undefined, 'FORTILINK'),
      ...[1, 2, 3, 4, 5].map(n =>
        makeFortiPort(`internal${n}`, `${n}`, 'rj45', '1G', undefined, 'INTERNAL', [`port${n}`]),
      ),
    ],
  },
  {
    id: 'fortigate_80f',
    vendor: 'fortigate',
    name: 'FortiGate 80F',
    shortSummary: '2x Shared GE RJ45/SFP WAN + 2x FortiLink + 6x Internal GE',
    rackUnits: 1,
    formFactor: 'desktop',
    surfaceTheme: 'fg_silver',
    hasFrontRearViews: true,
    legacyPortAliases: {
      'wan1-sfp': 'wan1',
      s1: 'wan1',
      'wan2-sfp': 'wan2',
      s2: 'wan2',
      dmz: 'wan1',
    },
    frontLeds: [
      { id: 'pwr', label: 'PWR', kind: 'pwr' },
      { id: 'sta', label: 'STA', kind: 'sys' },
      { id: 'alm', label: 'ALM', kind: 'alm' },
      { id: 'ha', label: 'HA', kind: 'ha' },
      { id: 'led_w1', label: 'WAN1', linkedPortId: 'wan1', kind: 'port' },
      { id: 'led_w2', label: 'WAN2', linkedPortId: 'wan2', kind: 'port' },
      { id: 'led_a', label: 'A', linkedPortId: 'a', kind: 'port' },
      { id: 'led_b', label: 'B', linkedPortId: 'b', kind: 'port' },
      { id: 'led_1', label: '1', linkedPortId: 'internal1', kind: 'port' },
      { id: 'led_2', label: '2', linkedPortId: 'internal2', kind: 'port' },
      { id: 'led_3', label: '3', linkedPortId: 'internal3', kind: 'port' },
      { id: 'led_4', label: '4', linkedPortId: 'internal4', kind: 'port' },
      { id: 'led_5', label: '5', linkedPortId: 'internal5', kind: 'port' },
      { id: 'led_6', label: '6', linkedPortId: 'internal6', kind: 'port' },
    ],
    datasheetSpecs: {
      formFactor: 'Desktop (Fanless Aluminum, Dual DC)',
      dimensionsMm: '40 × 216 × 178 mm',
      processorAsic: 'Fortinet SoC4 (SP4)',
      memoryStorage: '4 GB DRAM · Onboard Flash',
      performance: 'FW 10 Gbps · IPS 1.4 Gbps · NGFW 1 Gbps · Threat Prot. 900 Mbps',
      poeInfo: 'None',
      powerSupply: 'Dual Redundant DC 12V Jacks (DC1 / DC2)',
      interfaceSummary: [
        '2× GE RJ45/SFP Shared Media WAN Ports (wan1, wan2)',
        '2× GE RJ45 FortiLink Ports (a, b)',
        '6× GE RJ45 Internal Ports (internal1–internal6)',
        '1× RJ45 Console · 1× USB 3.0',
      ],
    },
    ports: [
      { id: 'dc1', label: 'DC1', type: 'dc_jack', speedLabel: '12V', matchAliases: [] },
      { id: 'dc2', label: 'DC2', type: 'dc_jack', speedLabel: '12V', matchAliases: [] },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 3.0', matchAliases: [] },
      { id: 'console', label: 'CONSOLE', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      makeFortiPort('wan1', 'WAN1', 'shared_media', '1G Combo', undefined, 'SHARED WAN', ['wan1-sfp', 's1']),
      makeFortiPort('wan2', 'WAN2', 'shared_media', '1G Combo', undefined, 'SHARED WAN', ['wan2-sfp', 's2']),
      makeFortiPort('a', 'A', 'rj45', '1G', undefined, 'FORTILINK'),
      makeFortiPort('b', 'B', 'rj45', '1G', undefined, 'FORTILINK'),
      ...[1, 2, 3, 4, 5, 6].map(n =>
        makeFortiPort(`internal${n}`, `${n}`, 'rj45', '1G', undefined, 'INTERNAL', [`port${n}`]),
      ),
    ],
  },
  {
    id: 'fortigate_100f',
    vendor: 'fortigate',
    name: 'FortiGate 100F',
    shortSummary: '18x GE RJ45 + 4x Shared (13–16) + 4x SFP (17–20) + 2x 10G SFP+ FortiLink',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'fg_silver',
    hasFrontRearViews: false,
    datasheetSpecs: {
      formFactor: '1U Rackmount (Brushed Silver Aluminum)',
      dimensionsMm: '44.45 × 432 × 254 mm',
      processorAsic: 'Fortinet SoC4 (SP4)',
      memoryStorage: '4 GB DRAM · Onboard Flash',
      performance: 'FW 20 Gbps · IPS 2.6 Gbps · NGFW 1.6 Gbps · Threat Prot. 1 Gbps',
      poeInfo: 'None',
      powerSupply: 'Dual Internal Redundant AC PSU (100–240V)',
      interfaceSummary: [
        '6× GE RJ45 System Ports (DMZ, MGMT, WAN1, WAN2, HA1, HA2)',
        '12× GE RJ45 Internal Ports (port1–port12)',
        '4× GE RJ45/SFP Shared Media Pairs (port13–port16)',
        '4× GE SFP Slots (port17–port20) + 2× 10G SFP+ FortiLink (X1, X2)',
      ],
    },
    ports: [
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 3.0', matchAliases: [] },
      { id: 'console', label: 'CONSOLE', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      makeFortiPort('dmz', 'DMZ', 'rj45', '1G', 1, 'MGMT/WAN/HA'),
      makeFortiPort('mgmt', 'MGMT', 'mgmt', '1G', 2, 'MGMT/WAN/HA'),
      makeFortiPort('wan1', 'WAN1', 'rj45', '1G', 1, 'MGMT/WAN/HA'),
      makeFortiPort('wan2', 'WAN2', 'rj45', '1G', 2, 'MGMT/WAN/HA'),
      makeFortiPort('ha1', 'HA1', 'rj45', '1G', 1, 'MGMT/WAN/HA'),
      makeFortiPort('ha2', 'HA2', 'rj45', '1G', 2, 'MGMT/WAN/HA'),
      ...Array.from({ length: 12 }, (_, i) =>
        makeFortiPort(`port${i + 1}`, `${i + 1}`, 'rj45', '1G', i % 2 === 0 ? 1 : 2, 'INTERNAL 1-12'),
      ),
      ...[13, 14, 15, 16].map((n, i) =>
        makeFortiPort(`port${n}`, `${n}`, 'shared_media', '1G Combo', i % 2 === 0 ? 1 : 2, 'SHARED 13-16'),
      ),
      ...[17, 18, 19, 20].map((n, i) =>
        makeFortiPort(`port${n}`, `${n}`, 'sfp', '1G SFP', i % 2 === 0 ? 1 : 2, 'SFP 17-20'),
      ),
      makeFortiPort('x1', 'X1', 'sfp_plus', '10G', 1, 'FORTILINK 10G'),
      makeFortiPort('x2', 'X2', 'sfp_plus', '10G', 2, 'FORTILINK 10G'),
    ],
  },
  {
    id: 'fortigate_200f',
    vendor: 'fortigate',
    name: 'FortiGate 200F',
    shortSummary: 'MGMT/HA + 16x GE RJ45 + 8x GE SFP + 4x 10G SFP+',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'fg_silver',
    hasFrontRearViews: false,
    datasheetSpecs: {
      formFactor: '1U Rackmount (Brushed Silver Aluminum)',
      dimensionsMm: '44.45 × 432 × 380 mm',
      processorAsic: 'Fortinet NP6XLite + CP9',
      memoryStorage: '8 GB DRAM · Onboard Flash',
      performance: 'FW 27 Gbps · IPS 5 Gbps · NGFW 3.5 Gbps · Threat Prot. 3 Gbps',
      poeInfo: 'None',
      powerSupply: 'Dual Internal Redundant AC PSU (100–240V)',
      interfaceSummary: [
        '2× GE RJ45 System Ports (MGMT, HA)',
        '16× GE RJ45 Internal Ports (port1–port16)',
        '8× GE SFP Slots (port17–port24)',
        '4× 10G SFP+ FortiLink / Uplink Slots (X1–X4)',
      ],
    },
    ports: [
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 3.0', matchAliases: [] },
      { id: 'console', label: 'CONSOLE', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      makeFortiPort('mgmt', 'MGMT', 'mgmt', '1G', 1, 'MGMT/HA'),
      makeFortiPort('ha', 'HA', 'rj45', '1G', 2, 'MGMT/HA', ['ha1']),
      ...Array.from({ length: 16 }, (_, i) =>
        makeFortiPort(`port${i + 1}`, `${i + 1}`, 'rj45', '1G', i % 2 === 0 ? 1 : 2, 'INTERNAL 1-16'),
      ),
      ...Array.from({ length: 8 }, (_, i) =>
        makeFortiPort(`port${i + 17}`, `${i + 17}`, 'sfp', '1G SFP', i % 2 === 0 ? 1 : 2, 'SFP 17-24'),
      ),
      ...[1, 2, 3, 4].map((n, i) =>
        makeFortiPort(`x${n}`, `X${n}`, 'sfp_plus', '10G', i % 2 === 0 ? 1 : 2, 'FORTILINK 10G'),
      ),
    ],
  },

  // ================= CISCO (5 MODELS) =================
  {
    id: 'cisco_isr4321',
    vendor: 'cisco',
    name: 'Cisco ISR 4321',
    shortSummary: '2x GE (1x Shared Combo + 1x RJ45) + 2x NIM Slots',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'cisco_charcoal',
    hasFrontRearViews: false,
    hasNimBay: true,
    expansionBays: [
      { label: 'NIM 0/1', widthUnits: 1 },
      { label: 'NIM 0/2', widthUnits: 1 },
    ],
    legacyPortAliases: {
      'gi0/0/0-sfp': 'gi0/0/0',
    },
    datasheetSpecs: {
      formFactor: '1U Rackmount / Desktop',
      dimensionsMm: '44.55 × 369.57 × 294.64 mm',
      processorAsic: 'Cisco Multicore Control/Data Plane',
      memoryStorage: '4 GB DRAM (up to 8 GB) · 4 GB Flash',
      performance: '50–100 Mbps Default/Boost Encrypted Throughput',
      poeInfo: 'Optional PoE via External Power Module',
      powerSupply: 'External AC/DC Power Supply',
      interfaceSummary: [
        '1× GE RJ45/SFP Shared Combo Port (Gi0/0/0)',
        '1× GE RJ45 Port (Gi0/0/1)',
        '2× NIM Expansion Slots (NIM 0/1, NIM 0/2)',
        '1× RJ45 CON · 1× AUX · 1× USB Console · 1× USB Type-A',
      ],
    },
    ports: [
      { id: 'console', label: 'CON', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      { id: 'aux', label: 'AUX', type: 'console', speedLabel: 'AUX', matchAliases: [] },
      { id: 'usb_con', label: 'U-CON', type: 'usb', speedLabel: 'Mini-USB', matchAliases: [] },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 2.0', matchAliases: [] },
      {
        id: 'gi0/0/0',
        label: 'Gi0/0/0',
        type: 'shared_media',
        speedLabel: '1G Combo',
        groupLabel: 'COMBO',
        matchAliases: ['Gi0/0/0', 'GigabitEthernet0/0/0'],
      },
      makeCiscoGi('0/0/', 1, undefined, 'GE 0/0/1'),
    ],
  },
  {
    id: 'cisco_isr4331',
    vendor: 'cisco',
    name: 'Cisco ISR 4331',
    shortSummary: '3x GE (Combo + RJ45 + SFP) + MGMT + 2x NIM + 1x SM-X',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'cisco_charcoal',
    hasFrontRearViews: false,
    hasNimBay: true,
    expansionBays: [
      { label: 'NIM 0/1', widthUnits: 1 },
      { label: 'NIM 0/2', widthUnits: 1 },
      { label: 'SM-X 1/0', widthUnits: 1.5 },
    ],
    datasheetSpecs: {
      formFactor: '1U Rackmount (Enterprise Steel)',
      dimensionsMm: '44.45 × 438.15 × 438.15 mm',
      processorAsic: 'Cisco Multicore Control/Data Plane',
      memoryStorage: '4 GB DRAM (up to 16 GB) · 4 GB Flash',
      performance: '100–300 Mbps Aggregate Throughput',
      poeInfo: 'Optional PoE via Internal Power Supply Upgrade',
      powerSupply: 'Internal AC PSU (250W / 450W PoE)',
      interfaceSummary: [
        '1× GE RJ45 Management Port (MGMT / Gi0)',
        '1× GE RJ45/SFP Shared Combo Port (Gi0/0/0)',
        '1× GE RJ45 Port (Gi0/0/1) + 1× GE SFP Port (Gi0/0/2)',
        '2× NIM Slots + 1× SM-X Service Module Slot',
      ],
    },
    ports: [
      { id: 'console', label: 'CON', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      { id: 'aux', label: 'AUX', type: 'console', speedLabel: 'AUX', matchAliases: [] },
      { id: 'usb_con', label: 'U-CON', type: 'usb', speedLabel: 'Mini-USB', matchAliases: [] },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 2.0', matchAliases: [] },
      { id: 'mgmt', label: 'MGMT', type: 'mgmt', speedLabel: '1G', matchAliases: ['GigabitEthernet0', 'Gi0'] },
      {
        id: 'gi0/0/0',
        label: 'Gi0/0/0',
        type: 'shared_media',
        speedLabel: '1G Combo',
        groupLabel: 'COMBO',
        matchAliases: ['Gi0/0/0', 'GigabitEthernet0/0/0'],
      },
      makeCiscoGi('0/0/', 1, undefined, 'GE 0/0/1-2'),
      {
        id: 'gi0/0/2',
        label: 'Gi0/0/2',
        type: 'sfp',
        speedLabel: '1G SFP',
        groupLabel: 'GE 0/0/1-2',
        matchAliases: ['Gi0/0/2', 'GigabitEthernet0/0/2'],
      },
    ],
  },
  {
    id: 'cisco_c2960x_24',
    vendor: 'cisco',
    name: 'Cisco Catalyst 2960-X 24-Port',
    shortSummary: '24x GE RJ45 (2x12) + 4x 1G SFP Uplinks',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'cisco_charcoal',
    hasFrontRearViews: false,
    hasModeButton: true,
    datasheetSpecs: {
      formFactor: '1U Rackmount (Catalyst 2960-X)',
      dimensionsMm: '44.5 × 445 × 279 mm',
      processorAsic: 'APM86392 Dual-Core 600 MHz',
      memoryStorage: '512 MB DRAM · 128 MB Flash',
      performance: '216 Gbps Switching · 71.4 Mpps Forwarding · FlexStack-Plus',
      poeInfo: 'Model Dependent (Non-PoE / 370W PoE+)',
      powerSupply: 'Internal Fixed AC PSU (Optional Redundant RPS)',
      interfaceSummary: [
        '24× 1G Gigabit Ethernet RJ45 (Gi1/0/1–Gi1/0/24)',
        '4× 1G SFP Uplink Ports (Gi1/0/25–Gi1/0/28)',
        '1× Mini-USB Console · 1× USB Type-A · Rear RJ45 Console & MGMT',
      ],
    },
    ports: [
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 2.0', matchAliases: [] },
      { id: 'console', label: 'CON', type: 'console', speedLabel: 'Mini-USB', matchAliases: [] },
      ...Array.from({ length: 24 }, (_, i) =>
        makeCiscoGi('1/0/', i + 1, i % 2 === 0 ? 1 : 2, i < 12 ? '1-12' : '13-24'),
      ),
      ...[25, 26, 27, 28].map((n, i) => ({
        id: `gi1/0/${n}`,
        label: `${n}`,
        type: 'sfp' as const,
        speedLabel: '1G SFP',
        row: (i % 2 === 0 ? 1 : 2) as 1 | 2,
        groupLabel: 'UPLINK SFP',
        matchAliases: [`Gi1/0/${n}`, `GigabitEthernet1/0/${n}`],
      })),
    ],
  },
  {
    id: 'cisco_c9200l_24p_4x',
    vendor: 'cisco',
    name: 'Cisco Catalyst 9200L-24P-4X',
    shortSummary: '24x GE PoE+ RJ45 (2x12) + 4x 10G SFP+ Uplinks',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'cisco_charcoal',
    hasFrontRearViews: false,
    hasModeButton: true,
    datasheetSpecs: {
      formFactor: '1U Rackmount (Catalyst 9200L Modern Trim)',
      dimensionsMm: '44 × 445 × 288 mm',
      processorAsic: 'UADP 2.0 Mini ASIC',
      memoryStorage: '2 GB DRAM · 4 GB Flash',
      performance: '128 Gbps Switching (208 Gbps Stacked) · 95.23 Mpps',
      poeInfo: '370W PoE+ Power Budget (30W/port IEEE 802.3at)',
      powerSupply: 'Dual Field-Replaceable Redundant PSU (PWR-C5-600WAC)',
      interfaceSummary: [
        '24× 1G Gigabit Ethernet PoE+ RJ45 (Gi1/0/1–Gi1/0/24)',
        '4× 10G SFP+ Fixed Uplinks (Te1/1/1–Te1/1/4)',
        'Blue Beacon LED · MODE Button · USB Type-A & Mini-USB Console',
      ],
    },
    ports: [
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 2.0', matchAliases: [] },
      { id: 'console', label: 'CON', type: 'console', speedLabel: 'Mini-USB', matchAliases: [] },
      ...Array.from({ length: 24 }, (_, i) =>
        makeCiscoGi('1/0/', i + 1, i % 2 === 0 ? 1 : 2, i < 12 ? '1-12' : '13-24'),
      ),
      ...[1, 2, 3, 4].map((n, i) => ({
        id: `te1/1/${n}`,
        label: `Te${n}`,
        type: 'sfp_plus' as const,
        speedLabel: '10G',
        row: (i % 2 === 0 ? 1 : 2) as 1 | 2,
        groupLabel: '10G UPLINK',
        matchAliases: [`Te1/1/${n}`, `TenGigabitEthernet1/1/${n}`],
      })),
    ],
  },
  {
    id: 'cisco_c9200l_48p_4x',
    vendor: 'cisco',
    name: 'Cisco Catalyst 9200L-48P-4X',
    shortSummary: '48x GE PoE+ RJ45 (4x12) + 4x 10G SFP+ Uplinks',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'cisco_charcoal',
    hasFrontRearViews: false,
    hasModeButton: true,
    datasheetSpecs: {
      formFactor: '1U Rackmount (Catalyst 9200L Modern Trim)',
      dimensionsMm: '44 × 445 × 288 mm',
      processorAsic: 'UADP 2.0 Mini ASIC',
      memoryStorage: '2 GB DRAM · 4 GB Flash',
      performance: '176 Gbps Switching (256 Gbps Stacked) · 130.95 Mpps',
      poeInfo: '740W PoE+ Power Budget (30W/port IEEE 802.3at)',
      powerSupply: 'Dual Field-Replaceable Redundant PSU (PWR-C5-1KWAC)',
      interfaceSummary: [
        '48× 1G Gigabit Ethernet PoE+ RJ45 (Gi1/0/1–Gi1/0/48)',
        '4× 10G SFP+ Fixed Uplinks (Te1/1/1–Te1/1/4)',
        'Blue Beacon LED · MODE Button · USB Type-A & Mini-USB Console',
      ],
    },
    ports: [
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB 2.0', matchAliases: [] },
      { id: 'console', label: 'CON', type: 'console', speedLabel: 'Mini-USB', matchAliases: [] },
      ...Array.from({ length: 48 }, (_, i) =>
        makeCiscoGi(
          '1/0/',
          i + 1,
          i % 2 === 0 ? 1 : 2,
          i < 12 ? '1-12' : i < 24 ? '13-24' : i < 36 ? '25-36' : '37-48',
        ),
      ),
      ...[1, 2, 3, 4].map((n, i) => ({
        id: `te1/1/${n}`,
        label: `Te${n}`,
        type: 'sfp_plus' as const,
        speedLabel: '10G',
        row: (i % 2 === 0 ? 1 : 2) as 1 | 2,
        groupLabel: '10G UPLINK',
        matchAliases: [`Te1/1/${n}`, `TenGigabitEthernet1/1/${n}`],
      })),
    ],
  },

  // ================= HUAWEI (2 MODELS) =================
  {
    id: 'huawei_ne8000_m1d',
    vendor: 'huawei',
    name: 'Huawei NetEngine 8000 M1D',
    shortSummary: '4x 10GE SFP+ + 16x GE SFP + 8x GE RJ45 + MEth0/0/0 (1U)',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'huawei_silver',
    hasFrontRearViews: false,
    datasheetSpecs: {
      formFactor: '1U Rackmount (ETSI 220 mm Depth)',
      dimensionsMm: '44.4 × 442 × 220 mm (H × W × D)',
      processorAsic: 'Integrated Huawei Solar Forwarding Engine',
      memoryStorage: 'Integrated Carrier Control Plane · Flash Storage',
      performance: 'Up to 120 Gbps – 240 Gbps Forwarding Capacity (M1D / M1D-B)',
      poeInfo: 'None (Metro Access & Aggregation Router)',
      powerSupply: '1+1 Redundant Hot-Swappable AC / DC Power Modules (PWR1 / PWR2)',
      interfaceSummary: [
        '4× 10GE/GE SFP+ Fixed Uplinks (10GE0/1/0–3)',
        '16× GE/FE SFP Fixed Optical Ports (GE0/1/0–15)',
        '8× GE/FE RJ45 Fixed Electrical Ports (GE0/2/0–7)',
        '1× GE MGMT (MEth0/0/0), CON, USB, 1PPS/TOD, CLK, ALM',
      ],
    },
    ports: [
      { id: 'console', label: 'CON', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      {
        id: 'meth0/0/0',
        label: 'MEth',
        type: 'mgmt',
        speedLabel: '1G',
        groupLabel: 'MGMT',
        matchAliases: ['MEth0/0/0', 'MEth0', 'mgmt'],
      },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB', matchAliases: [] },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `ge0/2/${i}`,
        label: `${i}`,
        type: 'rj45' as const,
        speedLabel: '1G',
        row: (i % 2 === 0 ? 1 : 2) as 1 | 2,
        groupLabel: 'GE RJ45 (0/2/0-7)',
        matchAliases: [`GE0/2/${i}`, `GigabitEthernet0/2/${i}`, `GE0/0/${16 + i}`, `GigabitEthernet0/0/${16 + i}`],
      })),
      ...Array.from({ length: 16 }, (_, i) => ({
        id: `ge0/1/${i}`,
        label: `${i}`,
        type: 'sfp' as const,
        speedLabel: '1G SFP',
        row: (i % 2 === 0 ? 1 : 2) as 1 | 2,
        groupLabel: 'GE SFP (0/1/0-15)',
        matchAliases: [`GE0/1/${i}`, `GigabitEthernet0/1/${i}`, `GE0/0/${i}`, `GigabitEthernet0/0/${i}`],
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `10ge0/1/${i}`,
        label: `X${i}`,
        type: 'sfp_plus' as const,
        speedLabel: '10G',
        row: (i % 2 === 0 ? 1 : 2) as 1 | 2,
        groupLabel: '10GE SFP+ (0/1/0-3)',
        matchAliases: [`10GE0/1/${i}`, `XGigabitEthernet0/1/${i}`, `10GE0/0/${i}`, `XGigabitEthernet0/0/${i}`],
      })),
    ],
  },
  {
    id: 'huawei_ne8000_m4',
    vendor: 'huawei',
    name: 'Huawei NetEngine 8000 M4',
    shortSummary: '2x 100GE QSFP28 + 4x 25GE SFP28 + 8x 10GE SFP+ + 8x GE + MEth0/0/0 (2U)',
    rackUnits: 2,
    formFactor: 'rack_2u',
    surfaceTheme: 'huawei_silver',
    hasFrontRearViews: false,
    datasheetSpecs: {
      formFactor: '2U Modular Rackmount (4 Service PIC Slots)',
      dimensionsMm: '88.1 × 442 × 220 mm (H × W × D)',
      processorAsic: 'Dual Huawei Solar Forwarding Engines · 2× IPU Control Slots',
      memoryStorage: 'Redundant Control Plane · Carrier Flash Storage',
      performance: 'Up to 640 Gbps – 1.2 Tbps System Forwarding Capacity',
      poeInfo: 'None (Metro Aggregation & Core Edge Router)',
      powerSupply: '1+1 Redundant Hot-Swappable AC / DC Power Modules (PWR1 / PWR2)',
      interfaceSummary: [
        '2× 100GE QSFP28 High-Speed Uplinks (100GE0/1/0–1)',
        '4× 25GE SFP28 Optical Ports (25GE0/1/0–3)',
        '8× 10GE SFP+ Optical Ports (10GE0/1/0–7)',
        '8× GE SFP/RJ45 Access Ports (GE0/1/0–7) + MEth0/0/0 MGMT',
      ],
    },
    ports: [
      { id: 'console', label: 'CON', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      {
        id: 'meth0/0/0',
        label: 'MEth',
        type: 'mgmt',
        speedLabel: '1G',
        groupLabel: 'MGMT',
        matchAliases: ['MEth0/0/0', 'MEth0', 'mgmt'],
      },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB', matchAliases: [] },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `ge0/1/${i}`,
        label: `${i}`,
        type: 'sfp' as const,
        speedLabel: '1G',
        row: (i % 2 === 0 ? 1 : 2) as 1 | 2,
        groupLabel: 'GE (0/1/0-7)',
        matchAliases: [`GE0/1/${i}`, `GigabitEthernet0/1/${i}`],
      })),
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `10ge0/1/${i}`,
        label: `X${i}`,
        type: 'sfp_plus' as const,
        speedLabel: '10G',
        row: (i % 2 === 0 ? 1 : 2) as 1 | 2,
        groupLabel: '10GE (0/1/0-7)',
        matchAliases: [`10GE0/1/${i}`, `XGigabitEthernet0/1/${i}`],
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `25ge0/1/${i}`,
        label: `25G-${i}`,
        type: 'sfp28' as const,
        speedLabel: '25G',
        row: (i % 2 === 0 ? 1 : 2) as 1 | 2,
        groupLabel: '25GE (0/1/0-3)',
        matchAliases: [`25GE0/1/${i}`, `25GE0/2/${i}`],
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        id: `100ge0/1/${i}`,
        label: `100G-${i}`,
        type: 'qsfp28' as const,
        speedLabel: '100G',
        groupLabel: '100GE (0/1/0-1)',
        matchAliases: [`100GE0/1/${i}`, `100GE0/2/${i}`],
      })),
    ],
  },

  // ================= JUNIPER MX SERIES (3 MODELS) =================
  {
    id: 'juniper_mx204',
    vendor: 'juniper',
    name: 'Juniper MX204',
    shortSummary: '4x 100G QSFP28 + 8x 10G SFP+ + fxp0 (1U 400G)',
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'juniper_slate',
    hasFrontRearViews: false,
    datasheetSpecs: {
      formFactor: '1U Ultra-Compact Rackmount',
      dimensionsMm: '43.7 × 447 × 475 mm (H × W × D)',
      processorAsic: 'Juniper Trio (EA) Silicon · Integrated Intel Xeon Routing Engine',
      memoryStorage: '32 GB DRAM · 2× 100 GB SSD',
      performance: '400 Gbps System Throughput (Full Duplex)',
      poeInfo: 'None (Universal Edge / Peering Router)',
      powerSupply: '1+1 Redundant Hot-Swappable Rear AC / DC PSUs + 3× Rear Fan Modules',
      interfaceSummary: [
        '4× 100GbE / 40GbE QSFP28 Ports (PIC 0: et-0/0/0–3)',
        '8× 10GbE / 1GbE SFP+ Ports (PIC 1: xe-0/1/0–7)',
        '1× GE MGMT (fxp0), RJ45 Console, USB, 1PPS/10MHz/TOD Timing',
      ],
    },
    ports: [
      { id: 'console', label: 'CON', type: 'console', speedLabel: 'Serial', matchAliases: [] },
      {
        id: 'fxp0',
        label: 'fxp0',
        type: 'mgmt',
        speedLabel: '1G',
        groupLabel: 'MGMT',
        matchAliases: ['fxp0', 'em0', 'mgmt'],
      },
      { id: 'usb', label: 'USB', type: 'usb', speedLabel: 'USB', matchAliases: [] },
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `et-0/0/${i}`,
        label: `et-0/${i}`,
        type: 'qsfp28' as const,
        speedLabel: '100G',
        groupLabel: 'PIC 0 (100G QSFP28)',
        matchAliases: [`et-0/0/${i}`, `xe-0/0/${i}`],
      })),
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `xe-0/1/${i}`,
        label: `xe-1/${i}`,
        type: 'sfp_plus' as const,
        speedLabel: '10G',
        row: (i % 2 === 0 ? 1 : 2) as 1 | 2,
        groupLabel: 'PIC 1 (10G SFP+)',
        matchAliases: [`xe-0/1/${i}`, `ge-0/1/${i}`],
      })),
    ],
  },
  {
    id: 'juniper_mx104',
    vendor: 'juniper',
    name: 'Juniper MX104',
    shortSummary: '4x Modular MIC Slots + 4x Fixed 10G SFP+ + Dual RE/PEM (4U)',
    rackUnits: 4,
    formFactor: 'rack_4u',
    surfaceTheme: 'juniper_slate',
    hasFrontRearViews: false,
    defaultSlotModules: {
      mic_0_0: 'mic_4x10ge_sfpp',
      mic_0_1: 'mic_20x1ge_sfp',
      mic_1_0: 'mic_10x1ge_2x10ge',
      mic_1_1: 'blank',
    },
    modularSlots: [
      { slotKey: 'mic_0_0', label: 'MIC 0/0', options: JUNIPER_MX104_MIC_MODULES },
      { slotKey: 'mic_0_1', label: 'MIC 0/1', options: JUNIPER_MX104_MIC_MODULES },
      { slotKey: 'mic_1_0', label: 'MIC 1/0', options: JUNIPER_MX104_MIC_MODULES },
      { slotKey: 'mic_1_1', label: 'MIC 1/1', options: JUNIPER_MX104_MIC_MODULES },
    ],
    datasheetSpecs: {
      formFactor: '3.5U Rackmount (4U Rack Space · ETSI 240 mm Depth)',
      dimensionsMm: '155 × 447 × 241 mm (H × W × D)',
      processorAsic: 'Juniper Trio Silicon · Redundant Routing Engines (RE0 / RE1)',
      memoryStorage: '4 GB DRAM per RE · Dual NAND Flash',
      performance: '80 Gbps System Forwarding Capacity',
      poeInfo: 'None (Metro Ethernet & Mobile Backhaul Router)',
      powerSupply: '1+1 Redundant Hot-Swappable AC / DC Power Modules (PEM0 / PEM1)',
      interfaceSummary: [
        '4× Modular MIC Slots (MIC 0/0, 0/1, 1/0, 1/1)',
        '4× Fixed Built-In 10GbE SFP+ Uplinks (xe-2/0/0–3)',
        'Redundant RE0 / RE1 with GE MGMT (fxp0), CON, AUX, USB',
      ],
    },
    ports: buildJuniperMx104Ports(),
  },
  {
    id: 'juniper_mx240',
    vendor: 'juniper',
    name: 'Juniper MX240',
    shortSummary: '2x Modular MPC Line Cards + SCB0/RE0 + Craft LCD (5U)',
    rackUnits: 5,
    formFactor: 'rack_5u',
    surfaceTheme: 'juniper_slate',
    hasFrontRearViews: false,
    hasLcd: true,
    defaultSlotModules: {
      fpc1: 'mpc_4x100ge_8x10ge',
      fpc2: 'mpc_20x10ge_sfpp',
    },
    modularSlots: [
      { slotKey: 'fpc1', label: 'Slot 1 (FPC 1)', options: JUNIPER_MX240_MPC_MODULES },
      { slotKey: 'fpc2', label: 'Slot 2 (FPC 2)', options: JUNIPER_MX240_MPC_MODULES },
    ],
    datasheetSpecs: {
      formFactor: '5U Modular Rackmount',
      dimensionsMm: '221 × 445 × 622 mm (H × W × D)',
      processorAsic: 'Juniper Trio Silicon · Redundant SCB / Routing Engines',
      memoryStorage: 'Up to 64 GB DRAM per RE · Dual Redundant SSD',
      performance: 'Up to 3 Tbps System Capacity (SCB2 / MPC-dependent)',
      poeInfo: 'None (Core / Carrier Edge Universal Router)',
      powerSupply: 'Redundant Rear Hot-Swappable AC / DC Power Supplies (up to 4× PEM) + Hot-Swappable Fan Tray',
      interfaceSummary: [
        '2× Full-Width Modular MPC Line Card Slots (FPC 1, FPC 2)',
        'Dedicated SCB0 / RE0 Control Slot with GE MGMT (fxp0), CON, AUX, USB',
        'Front Craft Interface with Backlit Status LCD & Major/Minor Alarm Panel',
      ],
    },
    ports: buildJuniperMx240Ports(),
  },
]

export function resolveChassisDefinition(
  vendor: ChassisVendor,
  model: string,
  customRj45Count = 8,
  customSfpCount = 2,
  slotModules?: Record<string, string>,
): ChassisModelSpec {
  if (vendor !== 'generic') {
    const found = CHASSIS_CATALOG.find(m => m.id === model && m.vendor === vendor)
    if (found) {
      if (found.id === 'juniper_mx104') {
        return { ...found, ports: buildJuniperMx104Ports(slotModules ?? found.defaultSlotModules) }
      }
      if (found.id === 'juniper_mx240') {
        return { ...found, ports: buildJuniperMx240Ports(slotModules ?? found.defaultSlotModules) }
      }
      return found
    }
  }

  const rj45 = Math.max(0, Math.min(48, Number(customRj45Count) || 0))
  const sfp = Math.max(0, Math.min(16, Number(customSfpCount) || 0))
  const twoRowRj45 = rj45 > 12
  const twoRowSfp = sfp > 4

  const ports: PhysicalPortSpec[] = [
    ...Array.from({ length: rj45 }, (_, i) => ({
      id: `port${i + 1}`,
      label: `${i + 1}`,
      type: 'rj45' as const,
      speedLabel: '1G',
      row: twoRowRj45 ? ((i % 2 === 0 ? 1 : 2) as 1 | 2) : undefined,
      groupLabel: 'RJ45',
      matchAliases: [`port${i + 1}`, `ether${i + 1}`, `eth${i + 1}`, `gi1/0/${i + 1}`, `gigabitethernet1/0/${i + 1}`],
    })),
    ...Array.from({ length: sfp }, (_, i) => ({
      id: `sfp${i + 1}`,
      label: `S${i + 1}`,
      type: 'sfp_plus' as const,
      speedLabel: '10G SFP+',
      row: twoRowSfp ? ((i % 2 === 0 ? 1 : 2) as 1 | 2) : undefined,
      groupLabel: 'UPLINK',
      matchAliases: [`sfp${i + 1}`, `sfp-sfpplus${i + 1}`, `x${i + 1}`, `te1/1/${i + 1}`],
    })),
  ]

  return {
    id: 'generic_custom',
    vendor: 'generic',
    name: `Custom Switch / Router (${rj45}x RJ45, ${sfp}x SFP+)`,
    shortSummary: `${rj45}x RJ45 + ${sfp}x SFP/SFP+`,
    rackUnits: 1,
    formFactor: 'rack_1u',
    surfaceTheme: 'generic_dark',
    hasFrontRearViews: false,
    datasheetSpecs: {
      formFactor: '1U Generic Custom Chassis',
      dimensionsMm: '44.45 × 440 × 250 mm (Standard 19" 1U)',
      processorAsic: 'Custom / Generic Network Device',
      memoryStorage: 'N/A',
      performance: `${rj45}× 1G RJ45 + ${sfp}× 10G SFP+`,
      poeInfo: 'N/A',
      powerSupply: 'Standard AC/DC',
      interfaceSummary: [
        `${rj45}× Copper RJ45 Ports (port1–port${rj45})`,
        `${sfp}× Fiber SFP/SFP+ Uplinks (sfp1–sfp${sfp})`,
      ],
    },
    ports,
  }
}

export function resolveEffectivePortMappings(
  model: ChassisModelSpec,
  rawMappings: Record<string, number | null> | undefined,
): Record<string, number | null> {
  const out: Record<string, number | null> = { ...(rawMappings || {}) }
  if (!model.legacyPortAliases) return out
  for (const [oldId, newId] of Object.entries(model.legacyPortAliases)) {
    if (out[newId] == null && out[oldId] != null) {
      out[newId] = out[oldId]
    }
  }
  return out
}

export function isNonTrafficPortType(type: PhysicalPortType): boolean {
  return type === 'console' || type === 'usb' || type === 'dc_jack' || type === 'reset' || type === 'microsd'
}

function normPortToken(raw: string): string {
  return (raw || '').toLowerCase().replace(/\s+/g, '').trim()
}

export function autoMatchPortsToSensors(
  ports: PhysicalPortSpec[],
  trafficSensors: ChassisTrafficSensorBrief[],
): Record<string, number | null> {
  const mappings: Record<string, number | null> = {}
  const usedSensorIds = new Set<number>()

  const mappablePorts = ports.filter(p => !isNonTrafficPortType(p.type))

  // Pass 1: exact match on normalized if_name, if_descr, or cleaned sensor name
  for (const port of mappablePorts) {
    const aliases = [port.id, port.label, ...port.matchAliases].map(normPortToken).filter(Boolean)
    let matchedId: number | null = null

    for (const sensor of trafficSensors) {
      if (usedSensorIds.has(sensor.id)) continue
      const candidates = [
        sensor.if_name,
        sensor.if_descr,
        sensor.name.replace(/^traffic:\s*/i, ''),
      ]
        .map(normPortToken)
        .filter(Boolean)

      if (aliases.some(a => candidates.includes(a))) {
        matchedId = sensor.id
        break
      }
    }

    if (matchedId !== null) {
      mappings[port.id] = matchedId
      usedSensorIds.add(matchedId)
    }
  }

  // Pass 2: prefix / substring match (e.g. ether1-ISP or Traffic: ether1 (WAN))
  for (const port of mappablePorts) {
    if (mappings[port.id] != null) continue
    const aliases = [port.id, ...port.matchAliases].map(normPortToken).filter(Boolean)
    let matchedId: number | null = null

    for (const sensor of trafficSensors) {
      if (usedSensorIds.has(sensor.id)) continue
      const candidates = [
        sensor.if_name,
        sensor.if_descr,
        sensor.name.replace(/^traffic:\s*/i, ''),
      ]
        .map(normPortToken)
        .filter(Boolean)

      const hit = aliases.some(alias =>
        candidates.some(
          cand =>
            cand.startsWith(alias + '-') ||
            cand.startsWith(alias + '(') ||
            cand.startsWith(alias + '_') ||
            cand.includes(`(${alias})`),
        ),
      )
      if (hit) {
        matchedId = sensor.id
        break
      }
    }

    if (matchedId !== null) {
      mappings[port.id] = matchedId
      usedSensorIds.add(matchedId)
    }
  }

  return mappings
}
