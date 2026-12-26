export interface VlanColorSpec {
  name: string
  hex: string
  ringRgba: string
  badgeClass: string
  dotStyle: { backgroundColor: string }
}

const VLAN_PALETTE: VlanColorSpec[] = [
  {
    name: 'Cyan',
    hex: '#06B6D4',
    ringRgba: 'rgba(6, 182, 212, 0.55)',
    badgeClass: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/35',
    dotStyle: { backgroundColor: '#06B6D4' },
  },
  {
    name: 'Violet',
    hex: '#8B5CF6',
    ringRgba: 'rgba(139, 92, 246, 0.55)',
    badgeClass: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/35',
    dotStyle: { backgroundColor: '#8B5CF6' },
  },
  {
    name: 'Emerald',
    hex: '#10B981',
    ringRgba: 'rgba(16, 185, 129, 0.55)',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
    dotStyle: { backgroundColor: '#10B981' },
  },
  {
    name: 'Gold',
    hex: '#FFBB00',
    ringRgba: 'rgba(255, 187, 0, 0.55)',
    badgeClass: 'bg-[#FFBB00]/15 text-[#9A6700] dark:text-[#FFBB00] border-[#FFBB00]/35',
    dotStyle: { backgroundColor: '#FFBB00' },
  },
  {
    name: 'Crimson',
    hex: '#DF1B41',
    ringRgba: 'rgba(223, 27, 65, 0.55)',
    badgeClass: 'bg-[#DF1B41]/15 text-[#DF1B41] dark:text-[#F2385A] border-[#DF1B41]/35',
    dotStyle: { backgroundColor: '#DF1B41' },
  },
  {
    name: 'Blue',
    hex: '#3B82F6',
    ringRgba: 'rgba(59, 130, 246, 0.55)',
    badgeClass: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/35',
    dotStyle: { backgroundColor: '#3B82F6' },
  },
  {
    name: 'Fuchsia',
    hex: '#D946EF',
    ringRgba: 'rgba(217, 70, 239, 0.55)',
    badgeClass: 'bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-500/35',
    dotStyle: { backgroundColor: '#D946EF' },
  },
  {
    name: 'Lime',
    hex: '#84CC16',
    ringRgba: 'rgba(132, 204, 22, 0.55)',
    badgeClass: 'bg-lime-500/15 text-lime-700 dark:text-lime-300 border-lime-500/35',
    dotStyle: { backgroundColor: '#84CC16' },
  },
  {
    name: 'Orange',
    hex: '#F97316',
    ringRgba: 'rgba(249, 115, 22, 0.55)',
    badgeClass: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/35',
    dotStyle: { backgroundColor: '#F97316' },
  },
  {
    name: 'Prismatic',
    hex: '#635BFF',
    ringRgba: 'rgba(99, 91, 255, 0.55)',
    badgeClass: 'bg-[#635BFF]/15 text-[#635BFF] dark:text-[#7A73FF] border-[#635BFF]/35',
    dotStyle: { backgroundColor: '#635BFF' },
  },
  {
    name: 'Teal',
    hex: '#14B8A6',
    ringRgba: 'rgba(20, 184, 166, 0.55)',
    badgeClass: 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/35',
    dotStyle: { backgroundColor: '#14B8A6' },
  },
  {
    name: 'Pink',
    hex: '#EC4899',
    ringRgba: 'rgba(236, 72, 153, 0.55)',
    badgeClass: 'bg-pink-500/15 text-pink-700 dark:text-pink-300 border-pink-500/35',
    dotStyle: { backgroundColor: '#EC4899' },
  },
]

export function getVlanColor(vlanId: number): VlanColorSpec {
  const idx = Math.abs(Math.trunc(vlanId)) % VLAN_PALETTE.length
  return VLAN_PALETTE[idx]
}
