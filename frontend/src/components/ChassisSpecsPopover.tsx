import { useState } from 'react'
import { Cpu, HardDrive, Info, Layers, Ruler, ShieldCheck, Zap } from 'lucide-react'
import { Badge, Button, Dialog, DialogContent } from './arc'
import type { ChassisModelSpec } from '../data/chassisCatalog'

interface ChassisSpecsPopoverProps {
  spec: ChassisModelSpec
  compact?: boolean
}

function vendorLabel(vendor: ChassisModelSpec['vendor']): string {
  if (vendor === 'mikrotik') return 'MikroTik'
  if (vendor === 'fortigate') return 'Fortinet FortiGate'
  if (vendor === 'cisco') return 'Cisco'
  if (vendor === 'huawei') return 'Huawei NetEngine'
  if (vendor === 'juniper') return 'Juniper Networks'
  return 'Generic'
}

export function ChassisSpecsPopover({ spec, compact = false }: ChassisSpecsPopoverProps) {
  const [open, setOpen] = useState(false)
  const ds = spec.datasheetSpecs

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setOpen(true)}
        title={`View official hardware datasheet specs for ${spec.name}`}
        className={compact ? 'h-7 px-2 text-[11px]' : ''}
      >
        <Info className="w-3.5 h-3.5 mr-1 text-[#30B130]" />
        Specs
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={spec.name}
          description="Official Datasheet Reference — Hardware & Interface Specifications"
          className="max-w-xl"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge color="teal" size="sm">
                {vendorLabel(spec.vendor)}
              </Badge>
              <Badge tone="neutral" size="sm">
                {ds.formFactor}
              </Badge>
              <span className="text-[11px] font-mono text-[#425466] dark:text-[#ADBDCC]">
                {spec.id}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#425466] dark:text-[#ADBDCC]">
                  <Layers className="w-3.5 h-3.5 text-[#30B130]" />
                  Form Factor
                </div>
                <div className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">{ds.formFactor}</div>
              </div>

              <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#425466] dark:text-[#ADBDCC]">
                  <Ruler className="w-3.5 h-3.5 text-[#30B130]" />
                  Dimensions (H × W × D)
                </div>
                <div className="font-medium text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
                  {ds.dimensionsMm}
                </div>
              </div>

              <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#425466] dark:text-[#ADBDCC]">
                  <Cpu className="w-3.5 h-3.5 text-[#30B130]" />
                  Processor / ASIC
                </div>
                <div className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                  {ds.processorAsic}
                </div>
              </div>

              <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#425466] dark:text-[#ADBDCC]">
                  <HardDrive className="w-3.5 h-3.5 text-[#30B130]" />
                  Memory &amp; Storage
                </div>
                <div className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                  {ds.memoryStorage}
                </div>
              </div>

              <div className="sm:col-span-2 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#425466] dark:text-[#ADBDCC]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#635BFF]" />
                  Performance / Switching Capacity
                </div>
                <div className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                  {ds.performance}
                </div>
              </div>

              <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#425466] dark:text-[#ADBDCC]">
                  <Zap className="w-3.5 h-3.5 text-[#D97706]" />
                  PoE Support
                </div>
                <div className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">{ds.poeInfo}</div>
              </div>

              <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#425466] dark:text-[#ADBDCC]">
                  <Zap className="w-3.5 h-3.5 text-[#30B130]" />
                  Power Supply
                </div>
                <div className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                  {ds.powerSupply}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-3.5 space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                Interface Breakdown
              </div>
              <ul className="space-y-1 text-xs text-[#0A2540] dark:text-[#F6F9FC] list-disc list-inside">
                {ds.interfaceSummary.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>

            <div className="flex justify-end">
              <Button variant="secondary" size="sm" onClick={() => setOpen(false)}>
                Close
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
