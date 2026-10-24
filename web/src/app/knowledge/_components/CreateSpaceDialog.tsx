'use client';
/** S38 新建空间：重名 space.name_exists（输入框下红字、「创建」置灰直到改名），超限 space.limit（S12）。type 显式传 custom。 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input } from '@/components/ui/Input';
import { SPACE_NAME_MAX, codePointLength } from '@/lib/code-point-length';
import { ApiError } from '@/lib/errors';
import type { CopyKey } from '@/lib/i18n';
import { createSpace, limitOf } from '@/lib/knowledge/api';
import { useComposer } from './composer';

export function CreateSpaceDialog({ onCreated }: { onCreated?: (id: string) => void }) {
  const c = useComposer();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [errKey, setErrKey] = useState<CopyKey | null>(null);
  const [badName, setBadName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const tooLong = codePointLength(trimmed) > SPACE_NAME_MAX;
  const close = () => {
    setName('');
    setErrKey(null);
    setBadName(null);
    c.setCreateSpaceOpen(false);
  };
  const submit = async () => {
    if (!trimmed || busy || tooLong) return;
    setBusy(true);
    try {
      const s = await createSpace({ name: trimmed, type: 'custom' });
      void qc.invalidateQueries({ queryKey: ['spaces'] });
      close();
      if (s.id) onCreated?.(s.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CONFLICT_NAME_EXISTS') {
        setErrKey('space.name_exists');
        setBadName(trimmed);
      } else if (limitOf(e)?.resource === 'space') setErrKey('space.limit');
      else setErrKey('common.error');
    } finally {
      setBusy(false);
    }
  };
  const disabled = !trimmed || busy || tooLong || trimmed === badName || errKey === 'space.limit';
  return (
    <Dialog
      open={c.createSpaceOpen}
      onClose={close}
      title="新建空间"
      footer={
        <div className="flex w-full min-w-0 flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={close}>
            取消
          </Button>
          <Button
            type="button"
            data-testid="create-space-submit"
            disabled={disabled}
            onClick={() => void submit()}
          >
            创建
          </Button>
        </div>
      }
    >
      <div data-cell="S38" className="flex flex-col gap-2">
        <Input
          data-testid="space-name"
          aria-label="空间名"
          maxLength={SPACE_NAME_MAX}
          value={name}
          aria-invalid={!!errKey && trimmed === badName}
          onChange={(e) => {
            setName(e.target.value);
            if (errKey === 'space.name_exists') setErrKey(null);
          }}
        />
        {tooLong && <ErrorText data-testid="space-error" copyKey="common.too_long" />}
        {!tooLong && errKey && <ErrorText data-testid="space-error" copyKey={errKey} />}
      </div>
    </Dialog>
  );
}
