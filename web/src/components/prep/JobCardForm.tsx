'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { components } from '@/api/generated/schema';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorText } from '@/components/ui/ErrorText';
import { Input, Textarea } from '@/components/ui/Input';
import { UploadZone } from '@/components/ui/UploadZone';
import { useToast } from '@/components/ui/Toast';
import { XiaojiMini } from '@/components/ui/Xiaoji';
import { request } from '@/lib/api/client';
import { qk } from '@/lib/api/hooks';
import { createJobCard, getJobCard, updateJobCard } from '@/lib/api/prep';
import { ApiError, handleApiError } from '@/lib/errors';
import { t, type CopyKey } from '@/lib/i18n';
import { showsJ19bAfterJ14 } from '@/lib/prep/j14-reupload';
import { jdLengthIssue, SELF_MAX } from '@/lib/prep/progress';
import { resumeLibrary, type KnownResume } from '@/lib/prep/resumes';
import type { PrepCard } from '@/lib/prep/types';

type UploadFile = components['schemas']['UploadFile'];
type SharedResume = components['schemas']['SharedResume'];

function analyzedCard(card: PrepCard): boolean {
  return card.analyze_status === 'ready' || card.analyze_status === 'partial';
}

/**
 * 已有解析的普通重传。
 * 有 MSW notice（redact_failed / updated_free）时，免费那一次仍由 notice 画 J19b，这次上传不弹 prep.resume_updated。
 * 没有 notice 且 redact_status 为 failed 时也不是普通重传。
 */
function ordinaryResumeReupload(card: PrepCard | null | undefined): boolean {
  if (!card || !analyzedCard(card)) return false;
  if (card.j14_free_regen_used) return true;
  if (card.notice === 'redact_failed' || card.notice === 'updated_free') return false;
  // 没有 MSW notice 时，redact_status=failed 同样不是普通重传。
  if (card.redact_status === 'failed') return false;
  return true;
}

export function JobCardForm({
  mode,
  card,
  uploadEnabled,
  resumes,
  resumeFilesMax = 20,
  jobsFull,
  focusResume = false,
  onClose,
  onSaved,
  onDeleteCard,
  deleteDisabled = false,
}: {
  mode: 'create' | 'edit';
  card?: PrepCard | null;
  uploadEnabled: boolean;
  resumes: KnownResume[];
  resumeFilesMax?: number;
  jobsFull: boolean;
  /** 匹配卡上传简历入口打开后，焦点落在简历字段。 */
  focusResume?: boolean;
  onClose: () => void;
  onSaved: (card: PrepCard) => void;
  onDeleteCard?: () => void;
  deleteDisabled?: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const deleteCancelRef = useRef<HTMLButtonElement>(null);
  const resumeFocusRef = useRef<HTMLSelectElement>(null);
  const jdId = useId();
  const deleteReasonId = useId();
  const [title, setTitle] = useState(card?.title ?? '');
  const [company, setCompany] = useState(card?.company ?? '');
  const [jd, setJd] = useState(card?.jd_text ?? '');
  const [selfIntro, setSelfIntro] = useState(card?.self_intro ?? '');
  const [resumeId, setResumeId] = useState<string | null>(card?.resume_file_id ?? null);
  const [known, setKnown] = useState<KnownResume[]>(resumes);
  const [jdFileId, setJdFileId] = useState<string | null>(card?.jd_file_id ?? null);
  const [fileName, setFileName] = useState('');
  const [jdErr, setJdErr] = useState<'short' | 'long' | null>(null);
  const [selfErr, setSelfErr] = useState(false);
  const [titleBad, setTitleBad] = useState(false);
  const [titleErr, setTitleErr] = useState<CopyKey | null>(null);
  const [localKey, setLocalKey] = useState<CopyKey | null>(null);
  const [capHit, setCapHit] = useState(false);
  const [askDeleteResume, setAskDeleteResume] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const atCap = capHit || known.length >= resumeFilesMax;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const body = await request<{ items?: SharedResume[] }>('get', '/files', {
          query: { purpose: 'resume' },
        });
        if (cancelled) return;
        resumeLibrary.fill(Array.isArray(body?.items) ? body.items : []);
        setKnown(resumeLibrary.list());
        setLoadFailed(false);
      } catch {
        if (cancelled) return;
        setLoadFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function rememberFile(up: UploadFile) {
    resumeLibrary.note(up);
    setKnown(resumeLibrary.list());
  }
  async function onResume(f: File) {
    if (atCap) return;
    const fd = new FormData();
    fd.set('file', f);
    fd.set('purpose', 'resume');
    if (card?.id) fd.set('job_card_id', card.id);
    try {
      const up = await request<UploadFile>('post', '/files', { body: fd });
      if (up.redact_status === 'failed') {
        setResumeId(null);
        setFileName('');
        setLocalKey('prep.resume_redact_failed');
        return;
      }
      rememberFile(up);
      if (up.parse_status === 'failed' || up.parse_status === 'scanned_pdf') {
        setLocalKey('prep.resume_parse_failed');
        setResumeId(null);
        return;
      }
      if (up.redact_status === 'pending' || up.parse_status === 'pending') {
        setResumeId(up.id ?? null);
        setFileName(up.filename ?? f.name);
        setLocalKey('prep.resume_pending');
        return;
      }
      setResumeId(up.id ?? null);
      setFileName(up.filename ?? f.name);
      setLocalKey(null);
      void qc.invalidateQueries({ queryKey: qk.config });
      // 上传成功只弹普通重传。免费句要等 PATCH 成功并读回 pending。
      const replaced = mode === 'edit' && !!up.id && up.id !== (card?.resume_file_id ?? null);
      if (replaced && ordinaryResumeReupload(card)) {
        toast(t('prep.resume_updated'), 'prep.resume_updated');
      }
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.code === 'LIMIT_EXCEEDED' &&
        e.details.key === 'resume_files'
      ) {
        setCapHit(true);
        return;
      }
      const r = handleApiError(e, 'resume', { 功能: '岗位解析' });
      setLocalKey(r.key);
    }
  }
  async function onJdFile(f: File) {
    const fd = new FormData();
    fd.set('file', f);
    fd.set('purpose', 'jd');
    if (card?.id) fd.set('job_card_id', card.id);
    try {
      const up = await request<UploadFile>('post', '/files', { body: fd });
      setJdFileId(up.id ?? null);
      const text = await f.text();
      if (text && !text.includes('\u0000')) setJd(text);
    } catch (e) {
      const r = handleApiError(e, 'prep', { 功能: '岗位解析' });
      setLocalKey(r.key);
    }
  }
  async function save() {
    setJdErr(null);
    setSelfErr(false);
    setTitleBad(false);
    setTitleErr(null);
    if (title.trim().length < 1 || title.length > 50) {
      setTitleBad(true);
      if (title.length > 50) setTitleErr('prep.title_too_long');
      return;
    }
    const issue = jdLengthIssue(jd);
    if (issue) {
      setJdErr(issue);
      return;
    }
    if (selfIntro.length > SELF_MAX) {
      setSelfErr(true);
      return;
    }
    if (mode === 'create' && jobsFull) return;
    const body = {
      title: title.trim(),
      company: company.trim() ? company.trim() : null,
      jd_text: jd,
      jd_file_id: jdFileId,
      resume_file_id: resumeId,
      self_intro: selfIntro.trim() ? selfIntro : null,
    };
    try {
      const saved =
        mode === 'create' ? await createJobCard(body) : await updateJobCard(card?.id ?? '', body);
      void qc.invalidateQueries({ queryKey: qk.jobCards });
      void qc.invalidateQueries({ queryKey: qk.config });
      if (mode === 'edit' && card?.id) {
        try {
          const read = await getJobCard(card.id);
          qc.setQueryData(qk.jobCard(card.id), read);
          if (showsJ19bAfterJ14(read)) {
            toast(t('prep.resume_updated_free'), 'prep.resume_updated_free');
          }
          onSaved(read);
          return;
        } catch {
          // 读回失败不提示免费。PATCH 已经成功。
        }
      }
      onSaved(saved);
    } catch (e) {
      const r = handleApiError(e, 'prep', { 功能: '岗位解析' });
      setLocalKey(r.key);
    }
  }
  async function confirmDeleteResume() {
    if (!resumeId) return;
    await request('delete', '/files/{fileId}', { params: { fileId: resumeId } });
    resumeLibrary.forget(resumeId);
    setKnown(resumeLibrary.list());
    setResumeId(null);
    setFileName('');
    setAskDeleteResume(false);
    setCapHit(false);
    void qc.invalidateQueries({ queryKey: qk.config });
    if (card?.id) {
      const next = await getJobCard(card.id);
      void qc.setQueryData(qk.jobCard(card.id), next);
    }
  }
  const options =
    resumeId && !known.some((row) => row.id === resumeId)
      ? [{ id: resumeId, filename: fileName || '已选简历' }, ...known]
      : known;

  return (
    <Dialog
      open
      onClose={onClose}
      className="max-w-lg"
      title={mode === 'create' ? '新建岗位卡' : '编辑岗位卡'}
      initialFocusRef={focusResume ? resumeFocusRef : undefined}
      footer={
        <>
          {mode === 'edit' && onDeleteCard ? (
            <span
              className="mr-auto inline-flex"
              title={deleteDisabled ? t('prep.task_in_progress') : undefined}
            >
              <Button
                type="button"
                variant="ghost"
                className="text-pink-deep"
                disabled={deleteDisabled}
                aria-disabled={deleteDisabled ? true : undefined}
                aria-describedby={deleteDisabled ? deleteReasonId : undefined}
                onClick={onDeleteCard}
              >
                删除岗位卡
              </Button>
              {deleteDisabled ? (
                <span id={deleteReasonId} className="sr-only" data-copy-key="prep.task_in_progress">
                  {t('prep.task_in_progress')}
                </span>
              ) : null}
            </span>
          ) : (
            <p className="mr-auto self-center text-xs text-fg-3">保存后可生成岗位解析（计次）</p>
          )}
          <Button variant="secondary" type="button" onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            onClick={() => void save()}
            disabled={mode === 'create' && jobsFull}
          >
            {mode === 'create' ? '保存并解析' : '保存'}
          </Button>
        </>
      }
    >
      <div data-testid="card-dialog" data-cell={mode === 'edit' ? 'J13' : 'prep-04'}>
        <XiaojiMini />
        <label className="mt-3 block text-ink">
          岗位名
          <Input
            aria-label="岗位名"
            value={title}
            aria-invalid={titleBad}
            aria-describedby={titleErr ? 'prep-title-error' : undefined}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        {titleErr && <ErrorText id="prep-title-error" copyKey={titleErr} />}
        <label className="mt-3 block text-ink">
          公司 · 可选
          <Input aria-label="公司" value={company} onChange={(e) => setCompany(e.target.value)} />
        </label>
        <label htmlFor={jdId} className="mt-3 block text-ink">
          JD · 粘贴或上传 txt / md / pdf
          <Textarea
            id={jdId}
            aria-label="JD"
            maxCount={20000}
            value={jd}
            aria-invalid={jdErr != null}
            onChange={(e) => setJd(e.target.value)}
          />
        </label>
        <div className="mt-2">
          <UploadZone hint="上传 JD（pdf / md / txt）" onFile={(f) => void onJdFile(f)} />
        </div>
        {jdErr === 'short' && <ErrorText data-cell="J6" copyKey="prep.jd_too_short" />}
        {selfErr && <ErrorText data-cell="J6" copyKey="prep.self_intro_limit" />}
        <div className="mt-4" data-testid="resume-field">
          {uploadEnabled && <p className="mb-2 text-ink">简历附件 · 可选</p>}
          {(uploadEnabled || options.length > 0) && (
            <select
              ref={resumeFocusRef}
              aria-label="已有简历"
              className="mb-2 h-10 w-full rounded border border-border bg-card px-3 text-sm"
              value={resumeId ?? ''}
              onChange={(e) => setResumeId(e.target.value || null)}
            >
              <option value="">不选简历</option>
              {options.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.filename}
                </option>
              ))}
            </select>
          )}
          {uploadEnabled ? (
            <>
              <div data-cell="J11" data-copy-key="prep.upload_hint">
                <UploadZone
                  hint="上传简历（pdf / md / txt）"
                  disabled={atCap}
                  onFile={(f) => void onResume(f)}
                />
                <p className="mt-1 text-xs text-fg-3">{t('prep.upload_hint')}</p>
              </div>
              {atCap && (
                <p data-testid="resume-cap" className="mt-1 text-xs text-pink-deep">
                  简历已满 {resumeFilesMax} 份，删掉不用的再上传
                </p>
              )}
              {fileName && <p className="mt-1 text-xs text-fg-2">{fileName} · 已去除个人信息</p>}
              {resumeId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mt-2"
                  onClick={() => setAskDeleteResume(true)}
                >
                  删除简历
                </Button>
              )}
            </>
          ) : (
            <p data-cell="J26" data-copy-key="prep.resume_upload_disabled">
              {t('prep.resume_upload_disabled')}
            </p>
          )}
          {loadFailed && (
            <p data-copy-key="common.load_failed" className="mt-1 text-sm text-fg-2">
              {t('common.load_failed')}
            </p>
          )}
        </div>
        <label className="mt-3 block text-ink">
          自述 · 可选，没有简历时可用几句话介绍经历
          <Textarea
            aria-label="自述"
            maxCount={SELF_MAX}
            value={selfIntro}
            onChange={(e) => setSelfIntro(e.target.value)}
          />
        </label>
        {localKey && <ErrorText className="mt-2" copyKey={localKey} vars={{ 功能: '岗位解析' }} />}
        {mode === 'create' && jobsFull && <ErrorText copyKey="prep.job_cards_full" />}
        <CrossBorder />
      </div>
      {askDeleteResume && (
        <Dialog
          open
          onClose={() => setAskDeleteResume(false)}
          title="删除这份简历？"
          initialFocusRef={deleteCancelRef}
          footer={
            <>
              <Button
                ref={deleteCancelRef}
                variant="secondary"
                type="button"
                onClick={() => setAskDeleteResume(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                className="bg-pink-deep"
                onClick={() => void confirmDeleteResume()}
              >
                确认删除
              </Button>
            </>
          }
        >
          <p data-cell="J22" data-copy-key="prep.resume_delete_confirm">
            {t('prep.resume_delete_confirm')}
          </p>
        </Dialog>
      )}
    </Dialog>
  );
}

/** 文案 key 里「了解更多」是方括号标记，页面上做成帮助链接。 */
function CrossBorder() {
  const text = t('prep.cross_border');
  const mark = '[了解更多]';
  const at = text.indexOf(mark);
  return (
    <p data-copy-key="prep.cross_border" className="mt-4 text-xs text-fg-3">
      {at < 0 ? (
        text
      ) : (
        <>
          {text.slice(0, at)}
          <a href="/help" className="text-primary">
            了解更多
          </a>
          {text.slice(at + mark.length)}
        </>
      )}
    </p>
  );
}
