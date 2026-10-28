// @vitest-environment jsdom
/**
 * 岗位卡打开时用 GET /files?purpose=resume 填简历下拉。
 * 刷新后会话内存是空的，下拉仍列出已上传的简历。
 * 本会话 note 过的简历接在服务端列表后面。J22 删除后不再出现。
 * 列表失败显示附录 F common.load_failed，JD 仍可输入。
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { JobCardForm } from '@/components/prep/JobCardForm';
import { t } from '@/lib/i18n';
import { resumeLibrary } from '@/lib/prep/resumes';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';
import { renderWithProviders } from './render-with-providers';

function renderForm(uploadEnabled: boolean, resumes: { id: string; filename: string }[]) {
  return renderWithProviders(
    <JobCardForm
      mode="create"
      uploadEnabled={uploadEnabled}
      resumes={resumes}
      jobsFull={false}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
}

function optionTexts() {
  const select = screen.getByLabelText('已有简历') as HTMLSelectElement;
  return [...select.options].map((option) => option.text);
}

afterEach(() => {
  cleanup();
});

describe('简历下拉从 GET /files?purpose=resume 加载', () => {
  it('刷新后下拉列出已上传的简历，本会话上传的仍追加', async () => {
    const older = mockPrep.seedFile({ filename: 'older.pdf' });
    const newer = mockPrep.seedFile({ filename: 'newer.pdf' });
    resumeLibrary.reset();
    resumeLibrary.note({ id: 'sess-1', filename: 'session.txt', purpose: 'resume' });
    renderForm(true, resumeLibrary.list());
    await waitFor(() => {
      expect(optionTexts()).toEqual(['不选简历', 'newer.pdf', 'older.pdf', 'session.txt']);
    });
    expect(resumeLibrary.list().map((row) => row.id)).toEqual([newer.id, older.id, 'sess-1']);
  });

  it('AC-09-48 关闭上传后已上传的简历仍可选择', async () => {
    const file = mockPrep.seedFile({ filename: 'kept.pdf' });
    resumeLibrary.reset();
    renderForm(false, []);
    const select = await screen.findByLabelText('已有简历');
    await waitFor(() => expect(optionTexts()).toEqual(['不选简历', 'kept.pdf']));
    expect(screen.getByTestId('resume-field').querySelector('input[type="file"]')).toBeNull();
    const line = screen.getByText(t('prep.resume_upload_disabled'));
    expect(line.getAttribute('data-copy-key')).toBe('prep.resume_upload_disabled');
    expect(line.getAttribute('data-cell')).toBe('J26');
    fireEvent.change(select, { target: { value: file.id } });
    expect((screen.getByLabelText('已有简历') as HTMLSelectElement).value).toBe(file.id);
    const jd = screen.getByLabelText('JD') as HTMLTextAreaElement;
    expect(jd.disabled).toBe(false);
    fireEvent.change(jd, { target: { value: '岗位描述仍可输入' } });
    expect(jd.value).toBe('岗位描述仍可输入');
  });

  it('J22 删除后下拉不再列出这份简历，再打开也不出现', async () => {
    const body = '正文不进下拉';
    const file = mockPrep.seedFile({ filename: 'gone.txt', text: body });
    resumeLibrary.reset();
    const view = renderForm(true, []);
    await waitFor(() => expect(optionTexts()).toEqual(['不选简历', 'gone.txt']));
    fireEvent.change(screen.getByLabelText('已有简历'), { target: { value: file.id } });
    fireEvent.click(screen.getByRole('button', { name: '删除简历' }));
    expect(screen.getByText(t('prep.resume_delete_confirm'))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(optionTexts()).toEqual(['不选简历']));
    expect(resumeLibrary.list()).toEqual([]);
    expect(screen.queryByText(body)).toBeNull();
    view.unmount();
    resumeLibrary.reset();
    renderForm(true, []);
    await screen.findByLabelText('已有简历');
    await waitFor(() => expect(optionTexts()).toEqual(['不选简历']));
    expect(resumeLibrary.list()).toEqual([]);
  });

  it('列表失败显示 common.load_failed，不挡住 JD', async () => {
    server.use(
      http.get('*/api/v1/files', () =>
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'down' }, { status: 500 }),
      ),
    );
    resumeLibrary.reset();
    resumeLibrary.note({ id: 'sess-1', filename: 'session.txt', purpose: 'resume' });
    renderForm(true, resumeLibrary.list());
    const line = await screen.findByText(t('common.load_failed'));
    expect(line.getAttribute('data-copy-key')).toBe('common.load_failed');
    expect(optionTexts()).toEqual(['不选简历', 'session.txt']);
    const jd = screen.getByLabelText('JD') as HTMLTextAreaElement;
    expect(jd.disabled).toBe(false);
    expect(jd.getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.change(jd, { target: { value: '失败后仍可写 JD' } });
    expect(jd.value).toBe('失败后仍可写 JD');
    expect((screen.getByRole('button', { name: '保存并解析' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});
