import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Button, Form, Modal } from 'antd';
import { EyeInvisibleOutlined, EyeOutlined, LockOutlined } from '@ant-design/icons';
import { changePassword, validPassword, verifySettingsPassword } from '../../components/security/access.ts';
import { Hint } from './FeatureHint.tsx';
import { StorageWarning } from './StorageWarning.tsx';

interface PasswordValues { password: string; confirmation: string }
const lengthMessage = '密码长度须为 1～10 个字符。';

function submittedPasswords(element: HTMLFormElement): PasswordValues {
  const data = new FormData(element);
  return { password: String(data.get('password') ?? ''), confirmation: String(data.get('confirmation') ?? '') };
}

interface FieldProps {
  id: string; name: keyof PasswordValues; label: string; autoComplete: 'current-password' | 'new-password';
  error: string; hint?: string; autoFocus?: boolean; disabled?: boolean;
}

function PasswordField({ id, name, label, autoComplete, error, hint, autoFocus, disabled }: FieldProps) {
  const [visible, setVisible] = useState(false);
  const topic = name === 'confirmation' ? 'passwordConfirm' : autoComplete === 'current-password' ? 'unlock' : 'newPassword';
  return <Form.Item label={label} htmlFor={id} validateStatus={error ? 'error' : undefined}
    help={error ? <span id={id + '-error'} role="alert">{error}</span> : undefined}
    extra={hint ? <span id={id + '-hint'}>{hint}</span> : undefined}>
    <div className="password-entry" data-invalid={error ? true : undefined}>
      {/* A native uncontrolled field preserves silent autofill through blur and re-render. */}
      <Hint topic={topic}><input id={id} name={name} type={visible ? 'text' : 'password'} autoComplete={autoComplete}
        autoFocus={autoFocus} disabled={disabled} autoCapitalize="none" spellCheck={false}
        aria-invalid={!!error} aria-describedby={[error && id + '-error', hint && id + '-hint'].filter(Boolean).join(' ') || undefined} /></Hint>
      <Hint topic="visibility"><Button htmlType="button" type="text" size="small" disabled={disabled} aria-label={visible ? '隐藏密码' : '显示密码'}
        aria-pressed={visible} icon={visible ? <EyeInvisibleOutlined /> : <EyeOutlined />}
        onMouseDown={event => event.preventDefault()} onClick={() => setVisible(value => !value)} /></Hint>
    </div>
  </Form.Item>;
}

export function PasswordDialog({ close, success }: { close: () => void; success: (configured: boolean) => void }) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const cancel = () => { alive.current = false; close(); };
  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const { password } = submittedPasswords(form);
    setBusy(true); setError('');
    try {
      const result = await verifySettingsPassword(password);
      if (!alive.current || submittedPasswords(form).password !== password) return;
      if (result === 'ok' || result === 'not-configured') success(result === 'ok');
      else if (result === 'invalid-length') setError(lengthMessage);
      else setError('设置密码不正确，请输入本浏览器保存的密码。');
    } catch { if (alive.current) setError('无法读取或验证设置密码，请检查浏览器的本地存储权限后重试。'); }
    finally { if (alive.current) setBusy(false); }
  }
  return <Modal open centered title={<span><LockOutlined /> 解锁设置</span>} width={380} footer={null} onCancel={cancel}>
    <StorageWarning />
    <form onSubmit={check} onInput={() => setError('')}><Form layout="vertical" component="div">
      <PasswordField id="settings-password" name="password" label="设置密码" autoComplete="current-password" autoFocus error={error} />
      <div className="dialog-actions"><Button onClick={cancel}>取消</Button><Button type="primary" htmlType="submit" loading={busy}>进入设置</Button></div>
    </Form></form>
  </Modal>;
}

function passwordErrors({ password, confirmation }: PasswordValues, submitting: boolean) {
  return {
    password: (submitting || password) && !validPassword(password) ? lengthMessage : '',
    confirmation: (submitting || confirmation) && (!confirmation || password !== confirmation) ? '两次输入的密码不一致。' : ''
  };
}

export function ChangePasswordDialog({ creating, close, success }: { creating: boolean; close: () => void; success: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [fields, setFields] = useState({ password: '', confirmation: '' });
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = submittedPasswords(event.currentTarget);
    const errors = passwordErrors(values, true);
    setFields(errors); setError('');
    if (errors.password || errors.confirmation) return;
    setBusy(true);
    try { await changePassword(values.password); }
    catch { setError('新密码未保存，请检查浏览器的本地存储权限后重试。'); setBusy(false); return; }
    success();
  }
  return <Modal open centered title={creating ? '设置密码' : '修改设置密码'} width={380} footer={null} onCancel={close}
    closable={!busy} keyboard={!busy} mask={{ closable: !busy }} zIndex={1100}>
    <StorageWarning />
    <form onSubmit={save} onInput={e => setFields(passwordErrors(submittedPasswords(e.currentTarget), false))}>
      <Form layout="vertical" component="div" requiredMark={false}>
        <PasswordField id="new-settings-password" name="password" label="新密码" autoComplete="new-password" autoFocus disabled={busy}
          hint="可使用 1～10 个字符。" error={fields.password} />
        <PasswordField id="confirm-settings-password" name="confirmation" label="确认新密码" autoComplete="new-password" disabled={busy} error={fields.confirmation} />
        {error && <Alert role="alert" type="error" title={error} />}
        <div className="dialog-actions"><Button disabled={busy} onClick={close}>取消</Button>
          <Button type="primary" loading={busy} htmlType="submit">{creating ? '保存密码' : '保存新密码'}</Button></div>
      </Form>
    </form>
  </Modal>;
}
