import { describe, expect, it } from 'vitest';

import * as cfgR from '@/app/api/v1/config/public/route';
import { PUBLIC_CONFIG_WHITELIST, getPublicConfig } from '@/server/kb/services/config';
import { UID } from './helpers';
import { call, installMemDeps } from './route-helpers';

/**
 * AC-G-19 白名单：openapi getPublicConfig 具名字段，定义在 config.ts。
 * public_config 种子是前三项；feature_questions_enabled 是文档中的只读镜像。
 * job_cards_max / resume_files_max 允许出现，缺省可以不返回。
 */

/** 预算、熔断、截断和限额覆盖。这些键不是公开开关。 */
const FORBIDDEN_OVERRIDES = {
  daily_budget_usd: 0,
  daily_budget: 1,
  cost_cutoff: 2,
  cost_cutoff_usd: 3,
  circuit_enabled: true,
  circuit: 'open',
  qa_daily: 100,
  organize_daily: 1,
  jobprep_daily: 1,
  questions_daily: 1,
  ppt_daily: 1,
  export_daily: 1,
  otp_email_daily: 1,
  job_step_retry_daily: 99,
  job_step_retry_user_daily: 99,
  entries_max: 1,
} as const;

const st = installMemDeps();

function keysOutsideWhitelist(body: Record<string, unknown> | null): string[] {
  return Object.keys(body ?? {})
    .filter(
      (key) => !PUBLIC_CONFIG_WHITELIST.includes(key as (typeof PUBLIC_CONFIG_WHITELIST)[number]),
    )
    .sort();
}

describe('AC-G-19 GET /config/public', () => {
  it('AC-G-19 匿名 200，键是 public_config 白名单子集，不含预算熔断限额', async () => {
    const anon = await call(cfgR.GET, 'GET', { token: null });
    expect(anon.status).toBe(200);
    expect(anon.body).toEqual({
      wechat_login_enabled: false,
      terms_version: '2026-10-v1',
      resume_upload_enabled: true,
      feature_questions_enabled: false,
    });
    expect(keysOutsideWhitelist(anon.body)).toEqual([]);

    const authed = await call(cfgR.GET, 'GET');
    expect(authed.status).toBe(200);
    expect(authed.body).toEqual(anon.body);
  });

  it('AC-G-19 配额覆盖和 entries_max 不进入响应；押题开关只读透出', async () => {
    st.repo.quotaOverrides.set(UID, { qa_daily: 100, export_daily: 1 });
    st.repo.entriesMax = 3;
    st.repo.featureQuestionsEnabled = true;
    const r = await call(cfgR.GET, 'GET', { token: null });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      wechat_login_enabled: false,
      terms_version: '2026-10-v1',
      resume_upload_enabled: true,
      feature_questions_enabled: true,
    });
    expect(r.body).not.toHaveProperty('qa_daily');
    expect(r.body).not.toHaveProperty('export_daily');
    expect(r.body).not.toHaveProperty('entries_max');
    expect(r.body).not.toHaveProperty('daily_budget_usd');
    expect(r.body).not.toHaveProperty('cost_cutoff');
    expect(r.body).not.toHaveProperty('circuit_enabled');
    expect(keysOutsideWhitelist(r.body)).toEqual([]);
  });

  it('AC-G-19 public_config 里的 daily_budget/cost_cutoff/circuit/限额覆盖仍被返回', async () => {
    // 预算、cost_cutoff、熔断和 *_daily 写进 public_config 时不出现在匿名响应里。
    st.repo.publicConfig = { ...st.repo.publicConfig, ...FORBIDDEN_OVERRIDES };
    st.repo.featureQuestionsEnabled = true;
    const r = await call(cfgR.GET, 'GET', { token: null });
    expect(r.status).toBe(200);
    expect(keysOutsideWhitelist(r.body)).toEqual([]);
    for (const key of Object.keys(FORBIDDEN_OVERRIDES)) {
      expect(r.body).not.toHaveProperty(key);
    }
    expect(r.body).toEqual({
      wechat_login_enabled: false,
      terms_version: '2026-10-v1',
      resume_upload_enabled: true,
      feature_questions_enabled: true,
    });
  });

  it('AC-G-19 白名单外键被丢弃', async () => {
    // daily_budget、cost_cutoff、circuit_* 和 *_daily 写进 public_config 时不进入匿名响应。
    st.repo.publicConfig = { ...st.repo.publicConfig, ...FORBIDDEN_OVERRIDES };
    st.repo.featureQuestionsEnabled = true;
    const body = await getPublicConfig(st.repo);
    expect(keysOutsideWhitelist(body)).toEqual([]);
    for (const key of Object.keys(FORBIDDEN_OVERRIDES)) {
      expect(body).not.toHaveProperty(key);
    }
    const anon = await call(cfgR.GET, 'GET', { token: null });
    expect(anon.status).toBe(200);
    expect(keysOutsideWhitelist(anon.body)).toEqual([]);
    for (const key of Object.keys(FORBIDDEN_OVERRIDES)) {
      expect(anon.body).not.toHaveProperty(key);
    }
  });

  it('AC-G-19 白名单键类型异常走默认值', async () => {
    st.repo.publicConfig = {
      wechat_login_enabled: 'yes',
      terms_version: 3,
      feature_questions_enabled: 'yes',
      resume_upload_enabled: true,
      job_cards_max: 40,
      resume_files_max: 8,
    };
    st.repo.featureQuestionsEnabled = false;
    const expected = {
      wechat_login_enabled: false,
      terms_version: '',
      resume_upload_enabled: true,
      job_cards_max: 40,
      resume_files_max: 8,
      feature_questions_enabled: false,
    };
    expect(await getPublicConfig(st.repo)).toEqual(expected);
    const anon = await call(cfgR.GET, 'GET', { token: null });
    expect(anon.status).toBe(200);
    expect(anon.body).toEqual(expected);
  });
});
