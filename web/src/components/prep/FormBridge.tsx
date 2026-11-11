'use client';
import { useQueryClient } from '@tanstack/react-query';
import { qk, usePublicConfig } from '@/lib/api/hooks';
import { limitsFrom } from '@/lib/prep/limits';
import { resumeLibrary } from '@/lib/prep/resumes';
import type { PrepCard } from '@/lib/prep/types';
import { JobCardForm } from './JobCardForm';

export function FormBridge(props: {
  mode: 'create' | 'edit';
  card: PrepCard | null;
  jobsFull: boolean;
  focusResume?: boolean;
  onClose: () => void;
  onSaved: (card: PrepCard) => void;
  onDeleteCard?: () => void;
  /** 生成中置灰「删除岗位卡」，不另做取消接口。 */
  deleteDisabled?: boolean;
}) {
  const cfg = usePublicConfig();
  const data = cfg.data;
  const { resumeFilesMax } = limitsFrom(data);
  const qc = useQueryClient();
  return (
    <JobCardForm
      mode={props.mode}
      card={props.card}
      uploadEnabled={data?.resume_upload_enabled !== false}
      focusResume={props.focusResume}
      resumes={resumeLibrary.list()}
      resumeFilesMax={resumeFilesMax}
      jobsFull={props.jobsFull}
      onClose={props.onClose}
      onDeleteCard={props.onDeleteCard}
      deleteDisabled={props.deleteDisabled}
      onSaved={(card) => {
        if (card.id) qc.setQueryData(qk.jobCard(card.id), card);
        void qc.invalidateQueries({ queryKey: qk.jobCards });
        props.onSaved(card);
      }}
    />
  );
}
