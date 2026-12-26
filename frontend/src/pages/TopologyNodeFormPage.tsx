import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Button, Input } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { FormPageLayout } from '../components/FormPageLayout'
import { useToast } from '../components/ToastProvider'
import { getReturnUrl } from '../hooks/useListReturnState'
import { createTopologyNode, getTopologyMap, updateTopologyNode } from '../api'

export default function TopologyNodeFormPage() {
  const { id } = useParams<{ id?: string }>()
  const navigate = useNavigate()
  const { showToast } = useToast()

  const isEdit = Boolean(id)
  const manualNodeId = id ? Number(id) : null
  const returnUrl = getReturnUrl('topology', '/topology')

  const [label, setLabel] = useState('')
  const [ipAddress, setIpAddress] = useState('')
  const [gatewayIp, setGatewayIp] = useState('')
  const [groupName, setGroupName] = useState('Default')
  const [notes, setNotes] = useState('')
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
        if (isEdit) {
          const found = res.nodes.find(n => n.manual_id === manualNodeId)
          if (!found) {
            setLoadError('Topology node not found.')
            return
          }
          setLabel(found.label)
          setIpAddress(found.ip_address)
          setGatewayIp(found.gateway_ip)
          setGroupName(found.group_name || 'Default')
          setNotes(found.notes || '')
        } else {
          setGroupName(res.groups[0] || 'Default')
        }
      })
      .catch(err => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load topology data.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [isEdit, manualNodeId])

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (saving) return

    if (!label.trim() || !ipAddress.trim()) {
      setSubmitError('Node Label and IP Address / Hostname are required.')
      return
    }

    setSaving(true)
    setSubmitError(null)
    try {
      if (isEdit && manualNodeId) {
        await updateTopologyNode(manualNodeId, {
          label: label.trim(),
          ip_address: ipAddress.trim(),
          gateway_ip: gatewayIp.trim(),
          group_name: groupName.trim() || 'Default',
          notes: notes.trim(),
        })
        showToast('Node Updated', 'success', `${label.trim()} updated.`)
      } else {
        await createTopologyNode({
          label: label.trim(),
          ip_address: ipAddress.trim(),
          gateway_ip: gatewayIp.trim(),
          group_name: groupName.trim() || 'Default',
          notes: notes.trim(),
        })
        showToast('Node Added', 'success', `${label.trim()} (${ipAddress.trim()}) added to topology.`)
      }
      navigate(returnUrl)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save topology node.'
      setSubmitError(msg)
      showToast('Failed to Save Node', 'error', msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={[
          { label: 'Topology', to: returnUrl },
          { label: isEdit ? 'Edit Node' : 'Add IP / Gateway' },
        ]}
        backTo={returnUrl}
        backLabel="Back to Topology"
        title={isEdit ? 'Edit Topology Node' : 'Add IP / Gateway Node'}
        subtitle="Add or update an IP address or gateway endpoint on the schematic topology map."
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 text-sm text-[#697386] dark:text-[#ADBDCC]">
          Loading topology node...
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 p-6 space-y-3">
          <p className="text-sm font-medium text-[#DF1B41]">{loadError}</p>
          <Button variant="secondary" onClick={() => navigate(returnUrl)}>
            Return to Topology
          </Button>
        </div>
      ) : (
        <FormPageLayout
          onSubmit={handleSubmit}
          onCancel={() => navigate(returnUrl)}
          saveLabel={isEdit ? 'Save Changes' : 'Add Node'}
          saving={saving}
          error={submitError}
          maxWidth="lg"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
            <Input
              label="Node Label"
              value={label}
              onChange={e => setLabel(e.target.value)}
              placeholder="e.g. Branch Router A"
              required
              className="h-[40px] box-border w-full min-w-0"
            />
            <Input
              label="Group"
              value={groupName}
              onChange={e => setGroupName(e.target.value)}
              placeholder="Default"
              className="h-[40px] box-border w-full min-w-0"
            />
            <Input
              label="IP Address / Hostname"
              value={ipAddress}
              onChange={e => setIpAddress(e.target.value)}
              placeholder="e.g. 10.10.2.15"
              required
              className="font-mono h-[40px] box-border w-full min-w-0"
            />
            <Input
              label="IP Gateway (Optional)"
              value={gatewayIp}
              onChange={e => setGatewayIp(e.target.value)}
              placeholder="e.g. 10.10.2.1"
              className="font-mono h-[40px] box-border w-full min-w-0"
            />
            <div className="sm:col-span-2">
              <Input
                label="Notes (Optional)"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="Optional description..."
                className="h-[40px] box-border w-full min-w-0"
              />
            </div>
          </div>
        </FormPageLayout>
      )}
    </div>
  )
}
