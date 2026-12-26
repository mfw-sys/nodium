import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, Input, Select } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { FormPageLayout } from '../components/FormPageLayout'
import { useToast } from '../components/ToastProvider'
import { getReturnUrl } from '../hooks/useListReturnState'
import { createSchematicTopologyLink, getTopologyMap } from '../api'
import type { TopologySchematicNode } from '../types'

export default function TopologyLinkFormPage() {
  const navigate = useNavigate()
  const { showToast } = useToast()
  const returnUrl = getReturnUrl('topology', '/topology')

  const [nodes, setNodes] = useState<TopologySchematicNode[]>([])
  const [sourceKey, setSourceKey] = useState('')
  const [targetKey, setTargetKey] = useState('')
  const [label, setLabel] = useState('')
  const [linkRole, setLinkRole] = useState<'primary' | 'backup'>('primary')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    getTopologyMap('')
      .then(res => {
        if (cancelled) return
        setNodes(res.nodes)
        setSourceKey(res.nodes[0]?.node_key ?? '')
        setTargetKey(res.nodes[1]?.node_key ?? '')
      })
      .catch(err => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load topology nodes.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const options = useMemo(
    () =>
      nodes.map(n => ({
        value: n.node_key,
        label: `${n.label} (${n.ip_address})`,
      })),
    [nodes],
  )

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (saving) return

    if (!sourceKey || !targetKey || sourceKey === targetKey) {
      setSubmitError('Please select two different nodes to link.')
      return
    }

    setSaving(true)
    setSubmitError(null)
    try {
      await createSchematicTopologyLink({
        source_key: sourceKey,
        target_key: targetKey,
        label: label.trim(),
        link_role: linkRole,
        curve_offset: linkRole === 'backup' ? 32 : 0,
      })
      showToast('Link Created', 'success', 'Custom topology link added.')
      navigate(returnUrl)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to create link.'
      setSubmitError(msg)
      showToast('Failed to Create Link', 'error', msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={[{ label: 'Topology', to: returnUrl }, { label: 'Add Link' }]}
        backTo={returnUrl}
        backLabel="Back to Topology"
        title="Add Custom Topology Link"
        subtitle="Connect two gateways or endpoints manually (e.g. Branch Gateway to Core Gateway)."
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 text-sm text-[#697386] dark:text-[#ADBDCC]">
          Loading topology nodes...
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 p-6 space-y-3">
          <p className="text-sm font-medium text-[#DF1B41]">{loadError}</p>
          <Button variant="secondary" onClick={() => navigate(returnUrl)}>
            Return to Topology
          </Button>
        </div>
      ) : nodes.length < 2 ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-6 space-y-3">
          <p className="text-sm text-[#697386] dark:text-[#ADBDCC]">
            At least two topology nodes are required to create a link.
          </p>
          <Button variant="secondary" onClick={() => navigate(returnUrl)}>
            Return to Topology
          </Button>
        </div>
      ) : (
        <FormPageLayout
          onSubmit={handleSubmit}
          onCancel={() => navigate(returnUrl)}
          saveLabel="Create Link"
          saving={saving}
          error={submitError}
          maxWidth="lg"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
            <Select
              label="Source Node"
              value={sourceKey}
              onValueChange={setSourceKey}
              options={options}
              className="h-[40px] box-border w-full min-w-0"
            />
            <Select
              label="Target Node"
              value={targetKey}
              onValueChange={setTargetKey}
              options={options}
              className="h-[40px] box-border w-full min-w-0"
            />
            <Input
              label="Link Label (Optional)"
              value={label}
              onChange={e => setLabel(e.target.value)}
              placeholder="e.g. Core Uplink"
              className="h-[40px] box-border w-full min-w-0"
            />
            <Select
              label="Link Role"
              value={linkRole}
              onValueChange={v => setLinkRole(v as 'primary' | 'backup')}
              options={[
                { value: 'primary', label: 'Primary Link' },
                { value: 'backup', label: 'Backup / Failover' },
              ]}
              className="h-[40px] box-border w-full min-w-0"
            />
          </div>
        </FormPageLayout>
      )}
    </div>
  )
}
