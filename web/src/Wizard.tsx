import { useCallback, useEffect, useState } from 'react';
import { createManaged, deleteManaged, previewManaged, updateManaged } from './api';
import { useItem } from './hooks';
import { CloseButton, Glyph, identityGlyph, supervisionGlyph, templateGlyph } from './icons';
import type { ConsoleStore } from './store';
import {
  CUSTOM_TEMPLATE_LABEL,
  IDENTITY_LABELS,
  SUPERVISION_LABELS,
  TEMPLATE_COMBINATIONS,
  TEMPLATE_LABELS,
  TEMPLATE_ORDER,
  templateFactsFor,
  templateKeyFor,
  templateLabelFor,
} from './templates';
import type { ManagedDraft, ManagedItemSnapshot, ResolvedCommand, TemplateKey } from './types';

export type WizardMode = 'create' | 'edit' | 'delete';

interface EnvRow {
  readonly key: string;
  readonly name: string;
  readonly value: string;
}

export interface WizardResult {
  readonly accepted: boolean;
  readonly detail: string;
}

const EMPTY_DRAFT: ManagedDraft = {
  id: '',
  label: '',
  projectId: null,
  executablePath: '',
  args: [],
  workingDirectory: '',
  environment: {},
  startWithController: true,
  identity: 'restricted',
  supervision: 'supervised',
  disabled: false,
};

function draftFrom(snapshot: ManagedItemSnapshot | null): ManagedDraft {
  if (snapshot === null) {
    return EMPTY_DRAFT;
  }
  const definition = snapshot.definition;
  return {
    id: snapshot.id.startsWith('managed:') ? snapshot.id.slice('managed:'.length) : snapshot.id,
    label: definition.label,
    projectId: definition.projectId,
    executablePath: definition.executablePath ?? '',
    args: definition.args ?? [],
    workingDirectory: definition.sourceDetail,
    environment: definition.environment ?? {},
    startWithController: snapshot.startWithController,
    identity: snapshot.identity ?? 'restricted',
    supervision: snapshot.supervision ?? 'supervised',
    disabled: snapshot.capabilities.readOnly,
  };
}

export function Wizard({
  store,
  token,
  mode,
  itemId,
  onClose,
  onDone,
}: {
  readonly store: ConsoleStore;
  readonly token: string | null;
  readonly mode: WizardMode;
  readonly itemId: string | null;
  readonly onClose: () => void;
  readonly onDone: (result: WizardResult) => void;
}): React.JSX.Element {
  const existing = useItem(store, itemId ?? '__none__');
  const initialDraft = draftFrom(itemId === null ? null : (existing?.snapshot ?? null));
  const [draft, setDraft] = useState<ManagedDraft>(initialDraft);
  const [envRows, setEnvRows] = useState<readonly EnvRow[]>(() =>
    Object.entries(initialDraft.environment).map(([name, value], index) => ({ key: `env-${index}`, name, value })),
  );
  const [argsText, setArgsText] = useState<string>(initialDraft.args.join('\n'));
  const [advanced, setAdvanced] = useState(false);
  const [preview, setPreview] = useState<ResolvedCommand | null>(null);
  const [errors, setErrors] = useState<readonly string[]>([]);
  const [status, setStatus] = useState<{ readonly code: number; readonly message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const patch = useCallback((next: Partial<ManagedDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    setPreview(null);
    setConfirming(false);
    setStatus(null);
  }, []);

  const applyTemplate = (key: TemplateKey): void => {
    const combination = TEMPLATE_COMBINATIONS[key];
    patch(key === 'gui' ? { ...combination, startWithController: true } : combination);
  };

  const environmentOf = (rows: readonly EnvRow[]): Record<string, string> => {
    const result: Record<string, string> = {};
    for (const row of rows) {
      const name = row.name.trim();
      if (name.length > 0) {
        result[name] = row.value;
      }
    }
    return result;
  };

  const currentDraft = (): ManagedDraft => ({
    ...draft,
    args: argsText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
    environment: environmentOf(envRows),
  });

  const runPreview = async (): Promise<void> => {
    if (token === null) {
      return;
    }
    setBusy(true);
    try {
      const result = await previewManaged(token, currentDraft(), mode === 'edit' ? 'update' : 'create');
      setPreview(result.command);
      setErrors(result.errors);
      setStatus(result.command === null && result.errors.length > 0 ? { code: result.status, message: '定义未通过校验' } : null);
    } finally {
      setBusy(false);
    }
  };

  const submitDelete = async (confirm: boolean): Promise<void> => {
    if (token === null || draft.id.length === 0) {
      return;
    }
    setBusy(true);
    try {
      const decision = await deleteManaged(token, `managed:${draft.id}`, confirm);
      if (decision.status === 428) {
        setConfirming(true);
        setStatus({ code: 428, message: (decision.body?.errors ?? ['需要显式确认']).join('；') });
        return;
      }
      if (decision.status === 200) {
        onDone({ accepted: true, detail: `${draft.label} 已删除` });
        onClose();
        return;
      }
      setStatus({ code: decision.status, message: (decision.body?.errors ?? [decision.errorMessage ?? '删除失败']).join('；') });
    } finally {
      setBusy(false);
    }
  };

  const submit = async (confirm: boolean): Promise<void> => {
    if (token === null) {
      return;
    }
    if (mode === 'delete') {
      await submitDelete(confirm);
      return;
    }
    setBusy(true);
    try {
      const payload = currentDraft();
      const decision =
        mode === 'edit' ? await updateManaged(token, payload, confirm) : await createManaged(token, payload, confirm);
      if (decision.status === 428) {
        setPreview(decision.body?.command ?? preview);
        setConfirming(true);
        setStatus({
          code: 428,
          message: (decision.body?.errors ?? ['控制器要求再次确认']).join('；'),
        });
        return;
      }
      if (decision.status === 200 || decision.status === 201) {
        onDone({ accepted: true, detail: `${payload.label} 已${mode === 'edit' ? '更新' : '创建'}` });
        onClose();
        return;
      }
      setPreview(decision.body?.command ?? null);
      setErrors(decision.body?.errors ?? []);
      setStatus({
        code: decision.status,
        message: (decision.body?.errors ?? [decision.errorMessage ?? '请求失败']).join('；'),
      });
    } finally {
      setBusy(false);
    }
  };

  const title =
    mode === 'delete' ? '删除托管服务' : mode === 'edit' ? '编辑托管服务' : '新增托管服务';

  if (mode === 'delete') {
    return (
      <div className="overlay" role="dialog" aria-modal="true" aria-label={title}>
        <div className="wizard wizard-narrow">
          <header className="wizard-head">
            <h2>{title}</h2>
            <CloseButton label="关闭" onClick={onClose} />
          </header>
          <div className="wizard-body">
            <p>
              将删除托管定义「<b>{draft.label}</b>」。若它的子进程仍在运行，控制器会先停止它，再删除定义。
            </p>
            {status !== null ? <p className="warn-line">HTTP {status.code}：{status.message}</p> : null}
            {confirming ? (
              <div className="confirm-box">
                <p>控制器已确认这一操作。请再次确认删除。</p>
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void submitDelete(true)}>
                  确认删除
                </button>
              </div>
            ) : (
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void submitDelete(false)}>
                删除
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={title}>
      <div className="wizard">
        <header className="wizard-head">
          <h2>{title}</h2>
          <CloseButton label="关闭" onClick={onClose} />
        </header>
        <div className="wizard-body">
          <section className="subsec template-sec">
            {(() => {
              const activeTemplate = templateKeyFor(draft.identity, draft.supervision);
              return (
                <>
                  <div className="subsec-head">
                    <h3>模板</h3>
                    {activeTemplate === null ? (
                      <span className="custom-mark" data-testid="wizard-custom-mark">
                        <Glyph name={templateGlyph(null)} />
                        {CUSTOM_TEMPLATE_LABEL}
                      </span>
                    ) : null}
                  </div>
                  <div className="template-grid" role="radiogroup" aria-label="模板">
                    {TEMPLATE_ORDER.map((key) => {
                      const selected = activeTemplate === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          tabIndex={selected || (activeTemplate === null && key === TEMPLATE_ORDER[0]) ? 0 : -1}
                          className={`tpl-card${selected ? ' tpl-card-on' : ''}`}
                          data-testid={`template-card-${key}`}
                          onClick={() => applyTemplate(key)}
                          onKeyDown={(event) => {
                            const step =
                              event.key === 'ArrowRight' || event.key === 'ArrowDown'
                                ? 1
                                : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                                  ? -1
                                  : 0;
                            if (step === 0) {
                              return;
                            }
                            event.preventDefault();
                            const index = (TEMPLATE_ORDER.indexOf(key) + step + TEMPLATE_ORDER.length) % TEMPLATE_ORDER.length;
                            const next = TEMPLATE_ORDER[index] ?? key;
                            applyTemplate(next);
                            event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-testid="template-card-${next}"]`)?.focus();
                          }}
                        >
                          <span className="tpl-title">
                            <Glyph name={templateGlyph(key)} />
                            <span className="tpl-name">{TEMPLATE_LABELS[key]}</span>
                          </span>
                          <span className="tpl-facts">{templateFactsFor(key)}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              );
            })()}
          </section>
          <div className="field-grid">
            <label className="field">
              <span>标识</span>
              <input
                value={draft.id}
                disabled={mode === 'edit'}
                placeholder="小写字母、数字与连字符"
                onChange={(event) => patch({ id: event.target.value.trim() })}
              />
            </label>
            <label className="field">
              <span>名称</span>
              <input value={draft.label} onChange={(event) => patch({ label: event.target.value })} />
            </label>
            <label className="field field-wide">
              <span>可执行文件绝对路径</span>
              <input
                className="mono"
                value={draft.executablePath}
                placeholder="D:\Path\Service\service.exe"
                onChange={(event) => patch({ executablePath: event.target.value })}
              />
              <em>必须是绝对路径且文件存在；控制器从不通过 shell 的 PATH 解析。</em>
            </label>
            <label className="field field-wide">
              <span>参数（每行一个）</span>
              <textarea
                className="mono"
                rows={3}
                value={argsText}
                onChange={(event) => {
                  setArgsText(event.target.value);
                  setPreview(null);
                  setConfirming(false);
                }}
              />
            </label>
            <label className="field field-wide">
              <span>工作目录</span>
              <input
                className="mono"
                value={draft.workingDirectory}
                onChange={(event) => patch({ workingDirectory: event.target.value })}
              />
            </label>
          </div>

          <section className="subsec">
            <div className="subsec-head">
              <h3>环境变量</h3>
              <span className="muted small">
                控制器会注入基础环境（SystemRoot、TEMP、APPDATA 等），这里只需写出要覆盖或新增的变量。
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setEnvRows((rows) => [...rows, { key: `env-${Date.now()}-${rows.length}`, name: '', value: '' }])}
              >
                添加变量
              </button>
            </div>
            {envRows.length === 0 ? (
              <p className="muted small">尚未添加变量。留空表示使用控制器注入的基础环境。</p>
            ) : (
              <ul className="env-list">
                {envRows.map((row) => (
                  <li key={row.key}>
                    <input
                      className="mono"
                      value={row.name}
                      placeholder="NAME"
                      onChange={(event) =>
                        setEnvRows((rows) =>
                          rows.map((entry) => (entry.key === row.key ? { ...entry, name: event.target.value } : entry)),
                        )
                      }
                    />
                    <input
                      className="mono"
                      value={row.value}
                      placeholder="值"
                      onChange={(event) =>
                        setEnvRows((rows) =>
                          rows.map((entry) => (entry.key === row.key ? { ...entry, value: event.target.value } : entry)),
                        )
                      }
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setEnvRows((rows) => rows.filter((entry) => entry.key !== row.key))}
                    >
                      移除
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="subsec">
            <label className="check">
              <input
                type="checkbox"
                checked={draft.startWithController}
                onChange={(event) => patch({ startWithController: event.target.checked })}
              />
              随控制器启动
            </label>
            <button type="button" className="link-btn" onClick={() => setAdvanced((value) => !value)}>
              {advanced ? '收起详细配置' : '详细配置'}
            </button>
            {advanced ? (
              <div className="advanced">
                <div className="opt-group">
                  <span className="opt-label">运行身份</span>
                  <div className="seg" role="radiogroup" aria-label="运行身份">
                    {(['elevated', 'user', 'restricted', 'low'] as const).map((identity) => (
                      <label className={`seg-opt${draft.identity === identity ? ' seg-opt-on' : ''}`} key={identity}>
                        <input type="radio" name="runIdentity" checked={draft.identity === identity} onChange={() => patch({ identity })} />
                        <Glyph name={identityGlyph(identity)} />
                        {IDENTITY_LABELS[identity]}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="opt-group">
                  <span className="opt-label">监管</span>
                  <div className="seg" role="radiogroup" aria-label="监管">
                    {(['supervised', 'detached'] as const).map((supervision) => (
                      <label className={`seg-opt${draft.supervision === supervision ? ' seg-opt-on' : ''}`} key={supervision}>
                        <input
                          type="radio"
                          name="supervisionMode"
                          checked={draft.supervision === supervision}
                          onChange={() => patch({ supervision })}
                        />
                        <Glyph name={supervisionGlyph(supervision)} />
                        {SUPERVISION_LABELS[supervision]}
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            ) : null}
          </section>

          {errors.length > 0 ? (
            <ul className="error-list">
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          ) : null}

          {status !== null ? (
            <p className="warn-line">
              HTTP {status.code}：{status.message}
            </p>
          ) : null}

          {preview !== null ? (
            <section className="confirm-box" data-testid="resolved-command">
              <h3>执行前确认</h3>
              <dl className="facts">
                <dt>完整命令行</dt>
                <dd className="mono wrap">{preview.commandLine}</dd>
                <dt>可执行文件</dt>
                <dd className="mono wrap">{preview.executablePath}</dd>
                <dt>工作目录</dt>
                <dd className="mono wrap">{preview.workingDirectory}</dd>
                <dt>运行身份 · 监管</dt>
                <dd data-testid="preview-identity-supervision">
                  <span className="icon-text">
                    <Glyph name={identityGlyph(preview.identity)} />
                    {IDENTITY_LABELS[preview.identity]}
                  </span>
                  <span className="sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="icon-text">
                    <Glyph name={supervisionGlyph(preview.supervision)} />
                    {SUPERVISION_LABELS[preview.supervision]}
                  </span>
                  <span className="sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="icon-text">
                    <Glyph name={templateGlyph(preview.templateKey)} />
                    {templateLabelFor(preview.templateKey)}
                  </span>
                </dd>
                <dt>显式环境</dt>
                <dd className="mono wrap">
                  {Object.keys(preview.environment).length === 0
                    ? '（无显式覆盖）'
                    : Object.entries(preview.environment)
                        .map(([name, value]) => `${name}=${value}`)
                        .join('\n')}
                </dd>
              </dl>
              <div className="confirm-actions">
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit(true)}>
                  确认并保存
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => setPreview(null)}>
                  返回修改
                </button>
              </div>
            </section>
          ) : (
            <div className="confirm-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => void runPreview()}>
                解析命令行
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit(false)}>
                提交
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
