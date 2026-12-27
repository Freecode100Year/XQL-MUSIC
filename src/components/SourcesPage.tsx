import React, { useCallback, useEffect, useState } from 'react';
import { API } from '../config';
import { refreshCustomSources } from '../customSources';

// Owner-only page for custom sources. The password is checked by the server
// on every request; this page only keeps it for the browser tab's lifetime.
const PASSWORD_KEY = 'xql_admin_password';

type Req = { url: string; method?: 'GET' | 'POST'; body?: string; bodyType?: 'form' | 'json'; path?: string; list?: string };
interface Source {
  id: string;
  name: string;
  enabled: boolean;
  headers: Record<string, string>;
  search: Req & { list: string; fields: Record<string, string>; durationUnit?: 's' | 'ms' };
  play?: Req;
  lyric?: Req;
}

const EMPTY: Source = {
  id: '', name: '', enabled: true, headers: {},
  search: { url: '', method: 'GET', list: '', fields: { id: 'id', name: 'name', artist: 'artist', album: '', pic: '', duration: '', url: '' }, durationUnit: 's' },
  play: { url: '', method: 'GET', path: '' },
  lyric: { url: '', method: 'GET', path: '' },
};

const FIELD_LABELS: Array<[string, string, boolean]> = [
  ['id', '歌曲编号', true], ['name', '歌名', true], ['artist', '歌手', false], ['album', '专辑', false],
  ['pic', '封面图片地址', false], ['duration', '时长', false], ['url', '音频地址（有就填）', false],
];

function headersToText(headers: Record<string, string>): string {
  return Object.entries(headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
}

function textToHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

// Drops empty optional requests so the server does not reject them.
function cleanForSave(source: Source): Source {
  const copy: Source = JSON.parse(JSON.stringify(source));
  if (!copy.play?.url?.trim()) delete copy.play;
  if (!copy.lyric?.url?.trim()) delete copy.lyric;
  return copy;
}

function withDefaults(source: any): Source {
  return {
    ...EMPTY, ...source,
    headers: source?.headers || {},
    search: { ...EMPTY.search, ...source?.search, fields: { ...EMPTY.search.fields, ...source?.search?.fields } },
    play: { ...EMPTY.play!, ...source?.play },
    lyric: { ...EMPTY.lyric!, ...source?.lyric },
  };
}

function RequestEditor({ title, value, onChange, pathLabel, pathHint, placeholders }: {
  title: string; value: Req; onChange: (next: Req) => void; pathLabel?: string; pathHint?: string; placeholders: string;
}) {
  return (
    <fieldset className="src-fieldset">
      <legend>{title}</legend>
      <label className="src-label">地址
        <input className="src-input" value={value.url} placeholder={`https://… 可用 ${placeholders}`} onChange={(e) => onChange({ ...value, url: e.target.value })} />
      </label>
      <div className="src-row">
        <label className="src-label">方式
          <select className="src-input" value={value.method || 'GET'} onChange={(e) => onChange({ ...value, method: e.target.value as 'GET' | 'POST' })}>
            <option value="GET">GET</option>
            <option value="POST">POST</option>
          </select>
        </label>
        {value.method === 'POST' && (
          <label className="src-label">请求体格式
            <select className="src-input" value={value.bodyType || 'form'} onChange={(e) => onChange({ ...value, bodyType: e.target.value as 'form' | 'json' })}>
              <option value="form">表单 (a=1&amp;b=2)</option>
              <option value="json">JSON</option>
            </select>
          </label>
        )}
      </div>
      {value.method === 'POST' && (
        <label className="src-label">请求体
          <textarea className="src-input src-textarea" value={value.body || ''} placeholder={value.bodyType === 'json' ? '{"q":"{keyword}"}' : 'q={keyword}&page={page}'} onChange={(e) => onChange({ ...value, body: e.target.value })} />
        </label>
      )}
      {pathLabel && (
        <label className="src-label">{pathLabel}
          <input className="src-input" value={value.path || ''} placeholder={pathHint} onChange={(e) => onChange({ ...value, path: e.target.value })} />
        </label>
      )}
    </fieldset>
  );
}

export function SourcesPage() {
  const [password, setPassword] = useState(() => sessionStorage.getItem(PASSWORD_KEY) || '');
  const [authed, setAuthed] = useState(false);
  const [sources, setSources] = useState<Source[]>([]);
  const [editing, setEditing] = useState<number | null>(null);   // index, or -1 for a new one
  const [draft, setDraft] = useState<Source>(EMPTY);
  const [headersText, setHeadersText] = useState('');
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [testKeyword, setTestKeyword] = useState('');
  const [testResult, setTestResult] = useState<any>(null);
  const [showJson, setShowJson] = useState(false);
  const [jsonText, setJsonText] = useState('');

  const admin = useCallback(async (method: string, body?: unknown, pw = password) => {
    const res = await fetch(API.CUSTOM_ADMIN, {
      method,
      headers: { 'X-Admin-Password': pw, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({ code: 0, msg: `HTTP ${res.status}` }));
    return { status: res.status, data };
  }, [password]);

  const login = useCallback(async (pw: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const { status, data } = await admin('GET', undefined, pw);
      if (data.code === 1) {
        sessionStorage.setItem(PASSWORD_KEY, pw);
        setAuthed(true);
        setSources((data.data || []).map(withDefaults));
      } else {
        if (status === 401) sessionStorage.removeItem(PASSWORD_KEY);
        setMessage({ text: data.msg || '登录失败', error: true });
      }
    } catch {
      setMessage({ text: '连不上网站服务器', error: true });
    } finally {
      setBusy(false);
    }
  }, [admin]);

  useEffect(() => {
    const saved = sessionStorage.getItem(PASSWORD_KEY);
    if (saved) login(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveAll = async (next: Source[]) => {
    setBusy(true);
    setMessage(null);
    try {
      const { data } = await admin('PUT', { sources: next.map(cleanForSave) });
      if (data.code === 1) {
        setSources((data.data || []).map(withDefaults));
        setMessage({ text: '已保存' });
        refreshCustomSources();
        return true;
      }
      setMessage({ text: data.msg || '保存失败', error: true });
    } catch {
      setMessage({ text: '保存失败：连不上网站服务器', error: true });
    } finally {
      setBusy(false);
    }
    return false;
  };

  const startEdit = (index: number) => {
    const source = index === -1 ? withDefaults({ ...EMPTY, id: `src${sources.length + 1}` }) : withDefaults(sources[index]);
    setDraft(source);
    setHeadersText(headersToText(source.headers));
    setTestResult(null);
    setEditing(index);
    setMessage(null);
  };

  const currentDraft = (): Source => ({ ...draft, headers: textToHeaders(headersText) });

  const saveDraft = async () => {
    const next = [...sources];
    if (editing === -1) next.push(currentDraft());
    else if (editing !== null) next[editing] = currentDraft();
    if (await saveAll(next)) setEditing(null);
  };

  const runTest = async () => {
    setBusy(true);
    setTestResult(null);
    try {
      const { data } = await admin('POST', { source: cleanForSave(currentDraft()), keyword: testKeyword });
      setTestResult(data);
    } catch {
      setTestResult({ code: 0, msg: '连不上网站服务器' });
    } finally {
      setBusy(false);
    }
  };

  const setSearch = (patch: Partial<Source['search']>) => setDraft((d) => ({ ...d, search: { ...d.search, ...patch } }));
  const setField = (key: string, value: string) => setDraft((d) => ({ ...d, search: { ...d.search, fields: { ...d.search.fields, [key]: value } } }));

  if (!authed) {
    return (
      <div className="sources-page page-transition">
        <form className="src-card src-login" onSubmit={(e) => { e.preventDefault(); login(password); }}>
          <h2>自定义音源</h2>
          <p className="src-hint">这个页面只给网站主人用，请输入管理密码。</p>
          <input className="src-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="管理密码" />
          <button className="src-btn src-btn-primary" type="submit" disabled={busy || !password}>{busy ? '正在验证…' : '进入'}</button>
          {message && <p className={message.error ? 'src-error' : 'src-ok'}>{message.text}</p>}
        </form>
      </div>
    );
  }

  if (editing !== null) {
    const f = draft.search.fields;
    return (
      <div className="sources-page page-transition">
        <div className="src-card">
          <div className="src-head">
            <h2>{editing === -1 ? '添加音源' : `编辑：${draft.name || draft.id}`}</h2>
            <button className="src-btn" onClick={() => setEditing(null)}>返回列表</button>
          </div>

          <div className="src-row">
            <label className="src-label">名称（显示在搜索标签上）
              <input className="src-input" value={draft.name} maxLength={40} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </label>
            <label className="src-label">编号（小写字母和数字）
              <input className="src-input" value={draft.id} maxLength={32} onChange={(e) => setDraft({ ...draft, id: e.target.value.toLowerCase() })} />
            </label>
          </div>
          <label className="src-check"><input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} /> 启用</label>

          <RequestEditor title="搜索" value={draft.search} onChange={(next) => setSearch(next)} placeholders="{keyword} {page} {limit} {offset}" />
          <fieldset className="src-fieldset">
            <legend>搜索结果怎么读</legend>
            <p className="src-hint">用点号写 JSON 里的位置，例如 <code>data.list</code>、<code>al.picUrl</code>；<code>ar.*.name</code> 会把每个歌手名连起来。结果列表留空表示整个回复就是列表。</p>
            <label className="src-label">结果列表位置
              <input className="src-input" value={draft.search.list} placeholder="data.songs" onChange={(e) => setSearch({ list: e.target.value })} />
            </label>
            <div className="src-grid">
              {FIELD_LABELS.map(([key, label, required]) => (
                <label key={key} className="src-label">{label}{required ? ' *' : ''}
                  <input className="src-input" value={f[key] || ''} onChange={(e) => setField(key, e.target.value)} />
                </label>
              ))}
              <label className="src-label">时长单位
                <select className="src-input" value={draft.search.durationUnit || 's'} onChange={(e) => setSearch({ durationUnit: e.target.value as 's' | 'ms' })}>
                  <option value="s">秒</option>
                  <option value="ms">毫秒</option>
                </select>
              </label>
            </div>
          </fieldset>

          <RequestEditor title="播放地址（搜索结果里没有音频地址时用）" value={draft.play || EMPTY.play!} onChange={(next) => setDraft({ ...draft, play: next })}
            placeholders="{id}" pathLabel="回复里音频地址的位置（留空 = 这个地址本身就是音频）" pathHint="data.url" />
          <RequestEditor title="歌词（可选）" value={draft.lyric || EMPTY.lyric!} onChange={(next) => setDraft({ ...draft, lyric: next })}
            placeholders="{id}" pathLabel="回复里歌词文本的位置" pathHint="lrc.lyric" />

          <fieldset className="src-fieldset">
            <legend>请求头（可选，每行一个）</legend>
            <textarea className="src-input src-textarea" value={headersText} placeholder={'Referer: https://example.com/\nCookie: …'} onChange={(e) => setHeadersText(e.target.value)} />
          </fieldset>

          <fieldset className="src-fieldset">
            <legend>测试（不会保存）</legend>
            <div className="src-row">
              <input className="src-input" value={testKeyword} placeholder="输入一个歌名" onChange={(e) => setTestKeyword(e.target.value)} />
              <button className="src-btn" onClick={runTest} disabled={busy || !testKeyword.trim()}>{busy ? '测试中…' : '测试'}</button>
            </div>
            {testResult && (testResult.code === 1 ? (
              <div className="src-test">
                <p className={testResult.data.count ? 'src-ok' : 'src-error'}>找到 {testResult.data.count} 首</p>
                {testResult.data.hits.length > 0 && (
                  <ol className="src-hits">
                    {testResult.data.hits.map((hit: any) => (
                      <li key={hit.id}>{hit.name} — {hit.artist || '（没有歌手）'}{hit.duration ? ` · ${hit.duration} 秒` : ''}{hit.pic ? ' · 有封面' : ''}{hit.hasUrl ? ' · 有音频地址' : ''} <small>编号 {hit.id}</small></li>
                    ))}
                  </ol>
                )}
                {testResult.data.play && <p>播放：{testResult.data.play}</p>}
                {testResult.data.lyric && <p>歌词：{testResult.data.lyric}</p>}
                {testResult.data.raw && <><p className="src-hint">没读到歌曲，下面是对方回复的开头，对照着填“结果列表位置”和字段：</p><pre className="src-raw">{testResult.data.raw}</pre></>}
              </div>
            ) : (
              <div className="src-test">
                <p className="src-error">{testResult.msg}</p>
                {testResult.raw && <pre className="src-raw">{testResult.raw}</pre>}
              </div>
            ))}
          </fieldset>

          <div className="src-actions">
            <button className="src-btn src-btn-primary" onClick={saveDraft} disabled={busy}>保存</button>
            <button className="src-btn" onClick={() => setEditing(null)}>取消</button>
          </div>
          {message && <p className={message.error ? 'src-error' : 'src-ok'}>{message.text}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="sources-page page-transition">
      <div className="src-card">
        <div className="src-head">
          <h2>自定义音源</h2>
          <div className="src-actions">
            <button className="src-btn src-btn-primary" onClick={() => startEdit(-1)}>添加音源</button>
            <button className="src-btn" onClick={() => { setJsonText(JSON.stringify(sources.map(cleanForSave), null, 2)); setShowJson(!showJson); }}>导入 / 导出</button>
            <button className="src-btn" onClick={() => { sessionStorage.removeItem(PASSWORD_KEY); setAuthed(false); setPassword(''); }}>退出</button>
          </div>
        </div>
        <p className="src-hint">启用的音源会出现在搜索页的标签里，也会加入“全网”搜索。音频经网站中转播放。</p>

        {showJson && (
          <div className="src-fieldset">
            <p className="src-hint">这里是全部音源的配置。可以复制保存，也可以粘贴别处的配置后点“用这份配置替换并保存”。</p>
            <textarea className="src-input src-textarea src-json" value={jsonText} onChange={(e) => setJsonText(e.target.value)} />
            <button className="src-btn src-btn-primary" disabled={busy} onClick={async () => {
              try {
                const parsed = JSON.parse(jsonText);
                const list = Array.isArray(parsed) ? parsed : [parsed];
                if (await saveAll(list.map(withDefaults))) setShowJson(false);
              } catch {
                setMessage({ text: '这不是有效的 JSON', error: true });
              }
            }}>用这份配置替换并保存</button>
          </div>
        )}

        {sources.length === 0 ? (
          <p className="src-empty">还没有自定义音源。</p>
        ) : (
          <ul className="src-list">
            {sources.map((source, index) => (
              <li key={source.id} className="src-item">
                <div>
                  <strong>{source.name}</strong> <small>{source.id}</small>
                  <div className="src-hint">{source.search.url}</div>
                </div>
                <div className="src-actions">
                  <label className="src-check"><input type="checkbox" checked={source.enabled} disabled={busy}
                    onChange={(e) => saveAll(sources.map((s, i) => i === index ? { ...s, enabled: e.target.checked } : s))} /> 启用</label>
                  <button className="src-btn" onClick={() => startEdit(index)}>编辑</button>
                  <button className="src-btn src-btn-danger" disabled={busy} onClick={() => {
                    if (window.confirm(`删除音源“${source.name}”？`)) saveAll(sources.filter((_, i) => i !== index));
                  }}>删除</button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {message && <p className={message.error ? 'src-error' : 'src-ok'}>{message.text}</p>}
      </div>
    </div>
  );
}
