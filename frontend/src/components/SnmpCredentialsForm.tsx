import { Input, PasswordField, Select } from './arc'
import type {
  SnmpConfigMasked,
  SnmpConfigPayload,
  SnmpV3AuthProtocol,
  SnmpV3PrivProtocol,
  SnmpV3SecurityLevel,
  SnmpVersion,
} from '../types'

interface SnmpCredentialsFormProps {
  value: SnmpConfigPayload
  onChange: (next: SnmpConfigPayload) => void
  maskedExisting?: SnmpConfigMasked | null
}

export function defaultSnmpConfigPayload(masked?: SnmpConfigMasked | null): SnmpConfigPayload {
  if (!masked) {
    return {
      version: 'none',
      port: 161,
      timeout_sec: 3,
      retries: 1,
      community: '',
      v3_username: '',
      v3_security_level: 'authPriv',
      v3_auth_protocol: 'SHA',
      v3_auth_password: '',
      v3_priv_protocol: 'AES',
      v3_priv_password: '',
    }
  }
  return {
    version: masked.version,
    port: masked.port || 161,
    timeout_sec: masked.timeout_sec || 3,
    retries: masked.retries ?? 1,
    community: '',
    v3_username: masked.v3_username || '',
    v3_security_level: masked.v3_security_level || 'authPriv',
    v3_auth_protocol: masked.v3_auth_protocol || 'SHA',
    v3_auth_password: '',
    v3_priv_protocol: masked.v3_priv_protocol || 'AES',
    v3_priv_password: '',
  }
}

export function SnmpCredentialsForm({
  value,
  onChange,
  maskedExisting,
}: SnmpCredentialsFormProps) {
  const version = value.version || 'none'
  const secLevel = value.v3_security_level || 'authPriv'

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="sm:col-span-2">
          <Select
            label="SNMP Version"
            value={version}
            onValueChange={v => onChange({ ...value, version: v as SnmpVersion })}
            options={[
              { value: 'none', label: 'Disabled / None' },
              { value: '2c', label: 'SNMP v2c' },
              { value: '3', label: 'SNMP v3' },
            ]}
          />
        </div>
        {version !== 'none' && (
          <>
            <Input
              label="Port"
              type="number"
              min={1}
              max={65535}
              value={String(value.port ?? 161)}
              onChange={e =>
                onChange({ ...value, port: Math.max(1, Number(e.target.value) || 161) })
              }
            />
            <Input
              label="Timeout (s)"
              type="number"
              min={1}
              max={15}
              value={String(value.timeout_sec ?? 3)}
              onChange={e =>
                onChange({ ...value, timeout_sec: Math.max(1, Number(e.target.value) || 3) })
              }
            />
          </>
        )}
      </div>

      {version === '2c' && (
        <PasswordField
          label="Community String"
          value={value.community ?? ''}
          onChange={e => onChange({ ...value, community: e.target.value })}
          placeholder={
            maskedExisting?.has_community
              ? 'Leave blank to keep existing'
              : 'e.g. public'
          }
          description={
            maskedExisting?.has_community
              ? 'A community string is already stored securely.'
              : undefined
          }
        />
      )}

      {version === '3' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="SNMP v3 Username"
              value={value.v3_username ?? ''}
              onChange={e => onChange({ ...value, v3_username: e.target.value })}
              placeholder="e.g. snmp-monitor"
            />
            <Select
              label="Security Level"
              value={secLevel}
              onValueChange={v =>
                onChange({ ...value, v3_security_level: v as SnmpV3SecurityLevel })
              }
              options={[
                { value: 'noAuthNoPriv', label: 'noAuthNoPriv' },
                { value: 'authNoPriv', label: 'authNoPriv' },
                { value: 'authPriv', label: 'authPriv' },
              ]}
            />
          </div>

          {(secLevel === 'authNoPriv' || secLevel === 'authPriv') && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Select
                label="Auth Protocol"
                value={value.v3_auth_protocol || 'SHA'}
                onValueChange={v =>
                  onChange({ ...value, v3_auth_protocol: v as SnmpV3AuthProtocol })
                }
                options={[
                  { value: 'SHA', label: 'SHA' },
                  { value: 'SHA256', label: 'SHA-256' },
                  { value: 'MD5', label: 'MD5' },
                ]}
              />
              <PasswordField
                label="Auth Password"
                value={value.v3_auth_password ?? ''}
                onChange={e => onChange({ ...value, v3_auth_password: e.target.value })}
                placeholder={
                  maskedExisting?.has_auth_password
                    ? 'Leave blank to keep existing'
                    : 'Enter auth password'
                }
              />
            </div>
          )}

          {secLevel === 'authPriv' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Select
                label="Privacy Protocol"
                value={value.v3_priv_protocol || 'AES'}
                onValueChange={v =>
                  onChange({ ...value, v3_priv_protocol: v as SnmpV3PrivProtocol })
                }
                options={[
                  { value: 'AES', label: 'AES-128' },
                  { value: 'AES256', label: 'AES-256' },
                  { value: 'DES', label: 'DES' },
                ]}
              />
              <PasswordField
                label="Privacy Password"
                value={value.v3_priv_password ?? ''}
                onChange={e => onChange({ ...value, v3_priv_password: e.target.value })}
                placeholder={
                  maskedExisting?.has_priv_password
                    ? 'Leave blank to keep existing'
                    : 'Enter privacy password'
                }
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
