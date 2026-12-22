import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { applyLedgerTransaction, createCustomer, createServiceRecord, getPendingLedgerTransaction, loadCustomers, loadServiceRecords, updateCustomer } from "./data";
import { formatMoney, parseAmountToCents, parseChargeCommand } from "./logic";
import { isSupabaseConfigured, supabase } from "./supabase";
import type { Customer, LedgerKind, NewCustomer, NewServiceRecord, PaymentMethod, ServiceRecord, VoicePreview } from "./types";

type Page = "home" | "customers" | "voice" | "appointments" | "settings";

const pageNames: Record<Page, string> = {
  home: "工作台",
  customers: "顾客",
  voice: "语音助手",
  appointments: "预约",
  settings: "我的"
};

const serviceAmountFields = [
  { key: "haircut_amount_cents", label: "剪发金额" },
  { key: "perm_amount_cents", label: "烫发金额" },
  { key: "color_amount_cents", label: "染发金额" },
  { key: "care_amount_cents", label: "护理金额" },
  { key: "other_amount_cents", label: "其他金额" }
] as const;
type ServiceAmountKey = typeof serviceAmountFields[number]["key"];

function daysSince(date: string | null): number | null {
  if (!date) return null;
  return Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 86400000));
}

function localDateInput(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function localDateTimeInput(date = new Date()): string {
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${localDateInput(date)}T${hour}:${minute}`;
}

function localDateTime(value: string): string {
  if (value.includes("T")) return new Date(value).toISOString();
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day, 12).toISOString();
}

function App() {
  const [page, setPage] = useState<Page>("home");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(!isSupabaseConfigured);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Customer | null>(null);
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [showEditCustomer, setShowEditCustomer] = useState(false);
  const [transactionKind, setTransactionKind] = useState<LedgerKind | null>(null);
  const [voiceText, setVoiceText] = useState("");
  const [voicePreview, setVoicePreview] = useState<VoicePreview | null>(null);
  const [voiceAttempted, setVoiceAttempted] = useState(false);
  const [toast, setToast] = useState("");
  const scrollPositions = useRef<Partial<Record<Page, number>>>({});

  const refreshCustomers = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await loadCustomers();
      setCustomers(result.customers);
      setOffline(result.offline);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "读取顾客资料失败。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!supabase) {
      void refreshCustomers();
      return;
    }
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data.session);
      setAuthReady(true);
      if (data.session) void refreshCustomers();
      else setLoading(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setAuthReady(true);
      if (nextSession) void refreshCustomers();
      else {
        setCustomers([]);
        setLoading(false);
      }
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [refreshCustomers]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 3200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    window.scrollTo(0, selected ? 0 : scrollPositions.current[page] ?? 0);
  }, [page, selected?.id]);

  function navigateTo(nextPage: Page) {
    if (!selected) scrollPositions.current[page] = window.scrollY;
    setSelected(null);
    setPage(nextPage);
  }

  function openCustomer(customer: Customer) {
    if (!selected) scrollPositions.current[page] = window.scrollY;
    setSelected(customer);
  }

  const filteredCustomers = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return customers;
    return customers.filter((customer) =>
      [customer.full_name, customer.wechat_name, customer.wechat_note, customer.phone]
        .some((value) => value?.toLocaleLowerCase().includes(query))
    );
  }, [customers, search]);

  async function handleNewCustomer(input: NewCustomer) {
    try {
      const customer = await createCustomer(input);
      setCustomers((current) => [customer, ...current]);
      setShowNewCustomer(false);
      setToast("顾客档案已保存");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存顾客失败。");
    }
  }

  async function handleUpdateCustomer(input: NewCustomer) {
    if (!selected) return;
    try {
      const customer = await updateCustomer(selected.id, input);
      setCustomers((current) => current.map((item) => item.id === customer.id ? customer : item));
      setSelected(customer);
      setShowEditCustomer(false);
      setError("");
      setToast("顾客资料已更新");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "修改顾客资料失败。");
    }
  }

  async function handleTransaction(kind: LedgerKind, amountCents: number, paymentMethod: PaymentMethod, note: string, idempotencyKey: string, confirmDuplicate: boolean) {
    if (!selected) return;
    try {
      const balance = await applyLedgerTransaction(selected.id, kind, amountCents, paymentMethod, note, idempotencyKey, confirmDuplicate);
      const updated = { ...selected, balance_cents: balance };
      setSelected(updated);
      setCustomers((current) => current.map((customer) => customer.id === updated.id ? updated : customer));
      setTransactionKind(null);
      setError("");
      setToast(kind === "charge" ? "消费流水已核验并记账" : "充值流水已核验并记账");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "交易未能完成，请核对流水。");
      throw reason;
    }
  }

  async function handleVoiceConfirm() {
    if (!voicePreview) return;
    const matches = customers.filter((customer) =>
      [customer.full_name, customer.wechat_name, customer.wechat_note]
        .some((value) => value?.trim() === voicePreview.customerName)
    );
    if (matches.length !== 1) {
      setError(matches.length > 1
        ? "匹配到多位顾客，请先进入顾客档案手动确认。"
        : "没有找到唯一匹配的顾客，请检查姓名或微信名称。");
      return;
    }
    openCustomer(matches[0]);
    setError("当前语音功能仅生成记账预览；服务档案、回访与邀约联动尚未开发，因此不会执行扣款。请使用顾客档案中的消费操作记账。");
  }

  if (isSupabaseConfigured && !authReady) return <LoadingScreen />;
  if (isSupabaseConfigured && !session) {
    return <AuthScreen />;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-mark" aria-hidden="true">Z</div>
        <div className="brand-copy">
          <strong>顾客经营</strong>
          <span>志超 · 发型师工作台</span>
        </div>
        <div className="topbar-right">
          {!isSupabaseConfigured && <span className="mode-pill">演示</span>}
          {offline && <span className="mode-pill warning-pill">离线缓存</span>}
          <button className="avatar-button" onClick={() => navigateTo("settings")} aria-label="打开我的">志</button>
        </div>
      </header>

      <main className="main-content" key={selected?.id ?? page}>
        {error && <div className="notice error-notice" role="alert">{error}<button onClick={() => setError("")}>知道了</button></div>}
        {!isSupabaseConfigured && <div className="demo-banner">演示模式 · 仅含虚构资料，不能保存或处理真实顾客信息</div>}
        {loading && <div className="loading-line">正在同步顾客资料…</div>}
        {selected ? (
          <CustomerDetail
            customer={selected}
            readOnly={!isSupabaseConfigured || offline}
            onBack={() => setSelected(null)}
            onEdit={() => setShowEditCustomer(true)}
            onRecharge={() => setTransactionKind("recharge")}
            onCharge={() => setTransactionKind("charge")}
            onServiceSaved={(record) => {
              const lastVisit = selected.last_visit_at && Date.parse(selected.last_visit_at) > Date.parse(record.service_date)
                ? selected.last_visit_at
                : record.service_date;
              const updated = { ...selected, last_visit_at: lastVisit };
              setSelected(updated);
              setCustomers((current) => current.map((customer) => customer.id === updated.id ? updated : customer));
              setToast("服务记录已保存");
            }}
          />
        ) : (
          <>
            {page === "home" && <HomePage customers={customers} onOpenCustomers={() => navigateTo("customers")} onSelect={openCustomer} />}
            {page === "customers" && (
              <CustomersPage
                customers={filteredCustomers}
                search={search}
                onSearch={setSearch}
                onSelect={openCustomer}
                readOnly={!isSupabaseConfigured || offline}
                onAdd={() => setShowNewCustomer(true)}
              />
            )}
            {page === "voice" && (
              <VoicePage
                text={voiceText}
                preview={voicePreview}
                attempted={voiceAttempted}
                onText={(value) => { setVoiceText(value); setVoicePreview(null); setVoiceAttempted(false); }}
                onParse={() => { setVoiceAttempted(true); setVoicePreview(parseChargeCommand(voiceText)); }}
                onConfirm={() => void handleVoiceConfirm()}
              />
            )}
            {page === "appointments" && <ComingSoonPage title="预约日程" detail="日历、时间冲突检查和预约状态正在开发中。" />}
            {page === "settings" && (
              <SettingsPage
                configured={isSupabaseConfigured}
                email={session?.user.email ?? null}
                onSignOut={() => void supabase?.auth.signOut()}
              />
            )}
          </>
        )}
      </main>

      <nav className="bottom-nav" aria-label="主导航">
        {(["home", "customers", "voice", "appointments", "settings"] as Page[]).map((item) => (
          <button
            key={item}
            className={`nav-item ${page === item && !selected ? "active" : ""} ${item === "voice" ? "voice-nav" : ""}`}
            onClick={() => navigateTo(item)}
          >
            <span className="nav-icon" aria-hidden="true">{navIcons[item]}</span>
            <span>{pageNames[item]}</span>
          </button>
        ))}
      </nav>

      {showNewCustomer && <CustomerForm onClose={() => setShowNewCustomer(false)} onSave={handleNewCustomer} />}
      {showEditCustomer && selected && <CustomerForm initialCustomer={selected} onClose={() => setShowEditCustomer(false)} onSave={handleUpdateCustomer} />}
      {transactionKind && selected && (
        <TransactionForm
          kind={transactionKind}
          customer={selected}
          onClose={() => setTransactionKind(null)}
          onSubmit={(amount, paymentMethod, note, key, confirmDuplicate, kind) => handleTransaction(kind, amount, paymentMethod, note, key, confirmDuplicate)}
        />
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

const navIcons: Record<Page, string> = {
  home: "⌂",
  customers: "♙",
  voice: "●",
  appointments: "▦",
  settings: "⋯"
};

function LoadingScreen() {
  return <div className="loading-screen"><div className="spinner" /><p>正在打开顾客工作台…</p></div>;
}

function AuthScreen() {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmationPending, setConfirmationPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setMessage("");
    setConfirmationPending(false);
    const result = mode === "login"
      ? await supabase.auth.signInWithPassword({ email, password })
      : await supabase.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: window.location.origin }
      });
    setBusy(false);
    if (result.error) setMessage(result.error.message);
    else if (mode === "signup" && !result.data.session) {
      setConfirmationPending(true);
      setMessage("验证邮件已发送。请使用最新邮件中的链接；链接会返回当前应用。");
    }
  }

  async function resendConfirmation() {
    if (!supabase || !email.trim()) return;
    setBusy(true);
    setMessage("");
    const result = await supabase.auth.resend({
      type: "signup",
      email: email.trim(),
      options: { emailRedirectTo: window.location.origin }
    });
    setBusy(false);
    if (result.error) setMessage(result.error.message);
    else setMessage("已重新发送验证邮件，请打开最新一封邮件。");
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="brand-mark large-mark">Z</div>
        <p className="eyebrow">PERSONAL STUDIO</p>
        <h1>欢迎回来</h1>
        <p className="muted">登录后安全访问你的顾客资料</p>
        <form onSubmit={(event) => void submit(event)} className="stack-form">
          <label>邮箱<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label>密码<input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          {message && <div className="inline-message" role="status">{message}</div>}
          <button className="primary-button wide-button" disabled={busy}>{busy ? "请稍候…" : mode === "login" ? "登录" : "创建账号"}</button>
        </form>
        {mode === "signup" && email.trim() && <button className="text-button centered" disabled={busy} onClick={() => void resendConfirmation()}>{busy ? "正在发送…" : confirmationPending ? "没有收到邮件？重新发送验证邮件" : "重新发送验证邮件"}</button>}
        <button className="text-button centered" onClick={() => { setMode(mode === "login" ? "signup" : "login"); setMessage(""); setConfirmationPending(false); }}>
          {mode === "login" ? "首次使用？创建个人账号" : "已有账号？返回登录"}
        </button>
      </div>
    </div>
  );
}

function HomePage({ customers, onOpenCustomers, onSelect }: {
  customers: Customer[];
  onOpenCustomers: () => void;
  onSelect: (customer: Customer) => void;
}) {
  const lowBalance = customers.filter((customer) => customer.balance_cents < 5000).length;
  const recent = [...customers]
    .filter((customer) => customer.last_visit_at)
    .sort((a, b) => Date.parse(b.last_visit_at!) - Date.parse(a.last_visit_at!))
    .slice(0, 3);

  return (
    <section className="page-section">
      <div className="welcome-row">
        <div>
          <p className="eyebrow">TODAY · {new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" }).format(new Date())}</p>
          <h1>早上好，志超</h1>
          <p className="muted">先看看今天的顾客经营安排。</p>
        </div>
        <div className="sun-icon" aria-hidden="true">☼</div>
      </div>

      <div className="metric-grid">
        <button className="metric-card primary-metric" onClick={onOpenCustomers}>
          <span>顾客总人数</span><strong>{customers.length}</strong><small>查看全部顾客　↗</small>
        </button>
        <button className="metric-card" onClick={onOpenCustomers}>
          <span>余额偏低</span><strong>{lowBalance}</strong><small>低于 ¥50</small>
        </button>
      </div>

      <div className="section-heading">
        <div><h2>最近到店</h2><p>持续了解每次服务后的感受</p></div>
        <button className="text-button" onClick={onOpenCustomers}>全部顾客　→</button>
      </div>
      <div className="customer-stack">
        {recent.length > 0 ? recent.map((customer) => (
          <button className="recent-customer" key={customer.id} onClick={() => onSelect(customer)}>
            <Initial name={customer.full_name} />
            <span className="recent-main"><strong>{customer.full_name}</strong><small>{customer.wechat_name || "未填写微信名称"} · {daysSince(customer.last_visit_at)} 天前</small></span>
            <span className="recent-trailing">{customer.discount_percent !== null ? `${customer.discount_percent}折` : "原价"}<b>›</b></span>
          </button>
        )) : <EmptyState title="还没有顾客资料" detail="添加顾客后，这里会显示最近到店情况。" />}
      </div>

      <div className="section-heading section-gap">
        <div><h2>今日工作</h2><p>回访、邀约和预约会集中显示在这里</p></div>
      </div>
      <div className="coming-card">
        <span className="coming-icon">✳</span>
        <div><strong>工作清单正在搭建</strong><p>回访与邀约自动任务、预约提醒尚未接入，当前不生成虚假提醒。</p></div>
      </div>
    </section>
  );
}

function CustomersPage({ customers, search, onSearch, onSelect, readOnly, onAdd }: {
  customers: Customer[];
  search: string;
  onSearch: (value: string) => void;
  onSelect: (customer: Customer) => void;
  readOnly: boolean;
  onAdd: () => void;
}) {
  return (
    <section className="page-section">
      <div className="page-title-row"><div><p className="eyebrow">CUSTOMER BOOK</p><h1>顾客</h1><p className="muted">维护关系，从了解每一位顾客开始。</p></div>
        {isSupabaseConfigured && <button className="primary-button add-button" onClick={onAdd} disabled={readOnly}>＋ 新增</button>}
      </div>
      <label className="search-box"><span aria-hidden="true">⌕</span><input value={search} onChange={(event) => onSearch(event.target.value)} placeholder="搜索姓名、微信名或备注" /></label>
      <div className="filter-row">
        <span className="filter-chip selected-chip">全部 <b>{customers.length}</b></span>
        <span className="filter-chip">按折扣查看　⌄</span>
      </div>
      <div className="customer-stack customer-list">
        {customers.map((customer) => (
          <button className="customer-row" key={customer.id} onClick={() => onSelect(customer)}>
            <Initial name={customer.full_name} />
            <span className="customer-main"><strong>{customer.full_name}</strong><small>{customer.wechat_name || customer.wechat_note || "暂无微信备注"}</small></span>
            <span className="customer-meta"><strong>{customer.discount_percent !== null ? `${customer.discount_percent}折` : "原价"}</strong><small>余额 {formatMoney(customer.balance_cents)}</small></span>
            <span className="chevron">›</span>
          </button>
        ))}
        {!customers.length && <EmptyState title="没有找到顾客" detail={search ? "试试微信昵称或备注关键词。" : "顾客资料会显示在这里。"} />}
      </div>
    </section>
  );
}

function CustomerDetail({ customer, readOnly, onBack, onEdit, onRecharge, onCharge, onServiceSaved }: {
  customer: Customer;
  readOnly: boolean;
  onBack: () => void;
  onEdit: () => void;
  onRecharge: () => void;
  onCharge: () => void;
  onServiceSaved: (record: ServiceRecord) => void;
}) {
  const [serviceRecords, setServiceRecords] = useState<ServiceRecord[]>([]);
  const [serviceLoading, setServiceLoading] = useState(true);
  const [serviceError, setServiceError] = useState("");
  const [showServiceForm, setShowServiceForm] = useState(false);
  const visitDays = daysSince(customer.last_visit_at);
  useEffect(() => {
    let active = true;
    if (readOnly) {
      setServiceRecords([]);
      setServiceLoading(false);
      return () => { active = false; };
    }
    setServiceLoading(true);
    setServiceError("");
    void loadServiceRecords(customer.id).then((records) => {
      if (active) setServiceRecords(records);
    }).catch((reason: unknown) => {
      if (active) setServiceError(reason instanceof Error ? reason.message : "读取服务记录失败。");
    }).finally(() => {
      if (active) setServiceLoading(false);
    });
    return () => { active = false; };
  }, [customer.id, readOnly]);

  async function saveServiceRecord(input: NewServiceRecord) {
    try {
      const record = await createServiceRecord(customer.id, input);
      setServiceRecords((current) => [record, ...current].sort((a, b) => b.service_date.localeCompare(a.service_date)));
      setShowServiceForm(false);
      setServiceError("");
      onServiceSaved(record);
    } catch (reason) {
      setServiceError(reason instanceof Error ? reason.message : "保存服务记录失败。");
      throw reason;
    }
  }

  const categoryTotals = serviceRecords.reduce((totals, record) => ({
    haircut: totals.haircut + record.haircut_amount_cents,
    perm: totals.perm + record.perm_amount_cents,
    color: totals.color + record.color_amount_cents,
    care: totals.care + record.care_amount_cents,
    other: totals.other + record.other_amount_cents
  }), { haircut: 0, perm: 0, color: 0, care: 0, other: 0 });
  const recordedTotal = Object.values(categoryTotals).reduce((total, amount) => total + amount, 0);

  return (
    <section className="page-section detail-page">
      <button className="back-button" onClick={onBack}>‹　顾客列表</button>
      <div className="profile-header">
        <Initial name={customer.full_name} large />
        <h1>{customer.full_name}</h1>
        <p className="muted">{customer.wechat_name || "微信名称未填写"}{customer.wechat_note ? ` · ${customer.wechat_note}` : ""}</p>
        <div className="tag-row">{customer.discount_percent !== null && <span className="soft-tag">{customer.discount_percent} 折会员</span>}{customer.tags?.map((tag) => <span className="soft-tag" key={tag}>{tag}</span>)}</div>
        <button className="secondary-button edit-profile-button" disabled={readOnly} onClick={onEdit}>编辑资料</button>
      </div>

      <div className="balance-panel">
        <div><span>会员余额</span><strong>{formatMoney(customer.balance_cents)}</strong></div>
        <span className="balance-lock">由服务器核验</span>
      </div>

      <div className="quick-actions">
        <button onClick={onCharge} disabled={readOnly} title={readOnly ? "演示模式不可记账" : undefined}><span>−</span>消费</button>
        <button onClick={onRecharge} disabled={readOnly} title={readOnly ? "演示模式不可记账" : undefined}><span>＋</span>充值</button>
        <button disabled title="预约功能尚未完成"><span>▦</span>预约</button>
        <button disabled title="回访功能尚未完成"><span>♡</span>回访</button>
      </div>

      <div className="detail-card">
        <div className="detail-line"><span>最近到店</span><strong>{customer.last_visit_at ? new Date(customer.last_visit_at).toLocaleDateString("zh-CN") : "暂无记录"}{visitDays !== null && <small> · {visitDays} 天前</small>}</strong></div>
        <div className="detail-line"><span>手机号</span><strong>{customer.phone ? maskPhone(customer.phone) : "未填写"}</strong></div>
        <div className="detail-line"><span>顾客偏好</span><strong>{customer.preference || "暂无记录"}</strong></div>
        {customer.important_note && <div className="important-note"><b>重点注意</b><p>{customer.important_note}</p></div>}
        {customer.notes && <div className="note-block"><span>备注</span><p>{customer.notes}</p></div>}
      </div>
      <section className="service-history">
        <div className="section-heading">
          <div><h2>服务记录</h2><p>从开始记录之日起逐步累计</p></div>
          <button className="primary-button add-button" disabled={readOnly} onClick={() => setShowServiceForm(true)}>＋ 记录本次</button>
        </div>
        {readOnly && <div className="notice neutral-notice">连接并完成数据库更新后，可开始记录服务；演示模式不会保存资料。</div>}
        {serviceError && <div className="notice error-notice" role="alert">{serviceError}<button onClick={() => setServiceError("")}>知道了</button></div>}
        {!readOnly && serviceLoading && <div className="loading-line">正在读取服务记录…</div>}
        {!readOnly && !serviceLoading && serviceRecords.length > 0 && (
          <div className="service-summary">
            <div className="service-summary-total"><span>已记录 {serviceRecords.length} 次 · 服务金额合计</span><strong>{formatMoney(recordedTotal)}</strong></div>
            <div className="service-category-grid">
              {[
                ["剪发", categoryTotals.haircut],
                ["烫发", categoryTotals.perm],
                ["染发", categoryTotals.color],
                ["护理", categoryTotals.care],
                ["其他", categoryTotals.other]
              ].map(([label, amount]) => <div key={label}><span>{label}</span><strong>{formatMoney(Number(amount))}</strong></div>)}
            </div>
          </div>
        )}
        {!readOnly && !serviceLoading && !serviceRecords.length && !serviceError && (
          <EmptyState title="还没有服务记录" detail="从今天开始记录，每次到店的服务和金额会逐渐形成统计。" />
        )}
        <div className="service-record-stack">
          {serviceRecords.map((record) => {
            const amount = record.haircut_amount_cents + record.perm_amount_cents + record.color_amount_cents + record.care_amount_cents + record.other_amount_cents;
            return (
              <article className="service-record-card" key={record.id}>
                <div className="service-record-heading"><div><strong>{new Date(record.service_date).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}</strong><small>{record.services.join("、") || "服务记录"}</small></div><b>{formatMoney(amount)}</b></div>
                <div className="service-record-categories">{[
                  ["剪发", record.haircut_amount_cents],
                  ["烫发", record.perm_amount_cents],
                  ["染发", record.color_amount_cents],
                  ["护理", record.care_amount_cents],
                  ["其他", record.other_amount_cents]
                ].filter(([, value]) => Number(value) > 0).map(([label, value]) => <span key={label}>{label} {formatMoney(Number(value))}</span>)}</div>
                {record.color_formula && <p><b>染发配方：</b>{record.color_formula}</p>}
                {record.perm_product && <p><b>烫发药水：</b>{record.perm_product}{record.perm_rod ? ` · ${record.perm_rod}` : ""}</p>}
                {(record.hair_type || record.hair_volume || record.scalp_condition) && <p><b>发质记录：</b>{[record.hair_type, record.hair_volume, record.scalp_condition].filter(Boolean).join(" · ")}</p>}
                {record.style_preferences && <p><b>发型方案：</b>{record.style_preferences}</p>}
                {(record.peroxide_strength || record.treatment) && <p><b>染护记录：</b>{[record.peroxide_strength, record.treatment].filter(Boolean).join(" · ")}</p>}
                {record.operation_notes && <p><b>操作记录：</b>{record.operation_notes}</p>}
                {record.result_feedback && <p><b>顾客反馈：</b>{record.result_feedback}</p>}
                {record.notes && <p>{record.notes}</p>}
                {record.next_service_advice && <p className="service-next-advice"><b>后续建议：</b>{record.next_service_advice}</p>}
                {(record.follow_up_at || record.next_perm_at || record.next_color_at) && <small className="service-plan-dates">
                  {record.follow_up_at && `回访 ${new Date(record.follow_up_at).toLocaleDateString("zh-CN")} `}
                  {record.next_perm_at && `下次烫发建议 ${new Date(record.next_perm_at).toLocaleDateString("zh-CN")} `}
                  {record.next_color_at && `下次染发建议 ${new Date(record.next_color_at).toLocaleDateString("zh-CN")}`}
                </small>}
              </article>
            );
          })}
        </div>
      </section>
      {showServiceForm && <ServiceRecordForm customer={customer} onClose={() => setShowServiceForm(false)} onSave={saveServiceRecord} />}
    </section>
  );
}

function VoicePage({ text, preview, attempted, onText, onParse, onConfirm }: {
  text: string;
  preview: VoicePreview | null;
  attempted: boolean;
  onText: (value: string) => void;
  onParse: () => void;
  onConfirm: () => void;
}) {
  return (
    <section className="page-section voice-page">
      <p className="eyebrow">VOICE WORKSPACE</p>
      <h1>说一句，先帮你整理好</h1>
      <p className="muted">点输入框使用 iPhone 键盘听写，或直接输入。内容会先解析成预览，不会自动保存或扣款。</p>
      <div className="voice-input-wrap">
        <textarea value={text} onChange={(event) => onText(event.target.value)} placeholder="例如：林小满今天烫发 1280 元，六折，会员卡扣款" rows={5} />
        <span className="mic-hint">⌨ 使用键盘上的麦克风听写</span>
      </div>
      <button className="primary-button wide-button" onClick={onParse} disabled={!text.trim()}>解析语音文字</button>
      <div className="supported-commands">
        <span>目前可预览</span><b>单项目消费 + 折扣</b><small>复杂项目、充值、预约和模糊姓名暂不自动处理。</small>
      </div>
      {attempted && text.trim() && !preview && <div className="notice neutral-notice">暂时无法安全识别这句话。请补充顾客姓名、项目、原价和折扣，或先手动编辑文字。</div>}
      {preview && (
        <div className="preview-card">
          <div className="preview-heading"><span className="preview-icon">✓</span><div><strong>记账预览</strong><small>请核对后再继续</small></div></div>
          <div className="preview-line"><span>顾客</span><strong>{preview.customerName}</strong></div>
          <div className="preview-line"><span>项目</span><strong>{preview.serviceName}</strong></div>
          <div className="preview-line"><span>原价</span><strong>{formatMoney(preview.originalCents)}</strong></div>
          <div className="preview-line"><span>折扣</span><strong>{preview.discountPercent}%</strong></div>
          <div className="preview-line total-line"><span>折后金额</span><strong>{formatMoney(preview.amountCents)}</strong></div>
          <div className="notice warning-notice">扣款确认暂未开放：目前还不能把消费、服务档案和后续回访原子联动。可从顾客档案使用独立消费记账。</div>
          <button className="secondary-button wide-button" onClick={onConfirm}>检查顾客匹配状态</button>
          <button className="text-button centered" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>返回修改原文</button>
        </div>
      )}
    </section>
  );
}

function ComingSoonPage({ title, detail }: { title: string; detail: string }) {
  return <section className="page-section"><p className="eyebrow">SCHEDULE</p><h1>{title}</h1><div className="empty-large"><div className="empty-symbol">◷</div><h2>日程功能正在开发</h2><p>{detail}</p></div></section>;
}

function SettingsPage({ configured, email, onSignOut }: { configured: boolean; email: string | null; onSignOut: () => void }) {
  return (
    <section className="page-section"><p className="eyebrow">PREFERENCES</p><h1>我的</h1>
      <div className="detail-card settings-card">
        <div className="settings-line"><span>数据连接</span><strong>{configured ? "Supabase · 已配置" : "本地演示"}</strong></div>
        <div className="settings-line"><span>账号</span><strong>{email || "未连接账号"}</strong></div>
        <div className="settings-line"><span>备份与恢复</span><strong className="muted">尚未开放</strong></div>
        <div className="settings-line"><span>服务项目和周期</span><strong className="muted">尚未开放</strong></div>
      </div>
      <p className="settings-note">正式录入真实资料前，请先确认已配置个人 Supabase 项目，并完成备份恢复和访问隔离验收。</p>
      {configured && <button className="secondary-button wide-button signout-button" onClick={onSignOut}>退出登录</button>}
    </section>
  );
}

function CustomerForm({ initialCustomer, onClose, onSave }: {
  initialCustomer?: Customer;
  onClose: () => void;
  onSave: (input: NewCustomer) => Promise<void>;
}) {
  const [name, setName] = useState(initialCustomer?.full_name ?? "");
  const [wechat, setWechat] = useState(initialCustomer?.wechat_name ?? "");
  const [wechatNote, setWechatNote] = useState(initialCustomer?.wechat_note ?? "");
  const [phone, setPhone] = useState(initialCustomer?.phone ?? "");
  const [discount, setDiscount] = useState(initialCustomer?.discount_percent?.toString() ?? "");
  const [preference, setPreference] = useState(initialCustomer?.preference ?? "");
  const [notes, setNotes] = useState(initialCustomer?.notes ?? "");
  const [importantNote, setImportantNote] = useState(initialCustomer?.important_note ?? "");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    await onSave({
      full_name: name.trim(),
      wechat_name: wechat.trim() || null,
      wechat_note: wechatNote.trim() || null,
      phone: phone.trim() || null,
      discount_percent: discount ? Number(discount) : null,
      notes: notes.trim() || null,
      preference: preference.trim() || null,
      important_note: importantNote.trim() || null
    });
    setBusy(false);
  }
  return (
    <Modal title={initialCustomer ? "编辑顾客资料" : "新增顾客"} onClose={onClose}>
      <form className="stack-form" onSubmit={(event) => void submit(event)}>
        <label>顾客姓名<input required autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="姓名或常用昵称" /></label>
        <label>微信名称<input value={wechat} onChange={(event) => setWechat(event.target.value)} placeholder="用于搜索和匹配" /></label>
        <label>微信备注<input value={wechatNote} onChange={(event) => setWechatNote(event.target.value)} placeholder="选填" /></label>
        <label>手机号<input type="tel" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="选填" /></label>
        <label>会员折扣（选填，%）<input type="number" min="0" max="100" step="1" value={discount} onChange={(event) => setDiscount(event.target.value)} placeholder="例如 60 表示六折" /></label>
        <label>偏好备注<textarea value={preference} onChange={(event) => setPreference(event.target.value)} rows={2} placeholder="例如：喜欢自然蓬松" /></label>
        <label>普通备注<textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} placeholder="选填" /></label>
        <label>重要注意事项<textarea value={importantNote} onChange={(event) => setImportantNote(event.target.value)} rows={2} placeholder="选填" /></label>
        <p className="security-caption">此处只修改顾客资料，不会更改会员余额或消费流水。</p>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose}>取消</button><button className="primary-button" disabled={busy}>{busy ? "保存中…" : initialCustomer ? "保存修改" : "保存顾客"}</button></div>
      </form>
    </Modal>
  );
}

function ServiceRecordForm({ customer, onClose, onSave }: {
  customer: Customer;
  onClose: () => void;
  onSave: (input: NewServiceRecord) => Promise<void>;
}) {
  const [serviceDate, setServiceDate] = useState(localDateTimeInput());
  const [serviceName, setServiceName] = useState("");
  const [amounts, setAmounts] = useState<Record<ServiceAmountKey, string>>({
    haircut_amount_cents: "",
    perm_amount_cents: "",
    color_amount_cents: "",
    care_amount_cents: "",
    other_amount_cents: ""
  });
  const [hairType, setHairType] = useState("");
  const [hairVolume, setHairVolume] = useState("");
  const [scalpCondition, setScalpCondition] = useState("");
  const [stylePreferences, setStylePreferences] = useState("");
  const [permProduct, setPermProduct] = useState("");
  const [permRod, setPermRod] = useState("");
  const [softeningMinutes, setSofteningMinutes] = useState("");
  const [heatMinutes, setHeatMinutes] = useState("");
  const [colorFormula, setColorFormula] = useState("");
  const [peroxideStrength, setPeroxideStrength] = useState("");
  const [treatment, setTreatment] = useState("");
  const [operationNotes, setOperationNotes] = useState("");
  const [resultFeedback, setResultFeedback] = useState("");
  const [notes, setNotes] = useState("");
  const [nextAdvice, setNextAdvice] = useState("");
  const [followUpDate, setFollowUpDate] = useState("");
  const [nextPermDate, setNextPermDate] = useState("");
  const [nextColorDate, setNextColorDate] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const haircutAmount = amounts.haircut_amount_cents.trim() ? parseAmountToCents(amounts.haircut_amount_cents) : 0;
    const permAmount = amounts.perm_amount_cents.trim() ? parseAmountToCents(amounts.perm_amount_cents) : 0;
    const colorAmount = amounts.color_amount_cents.trim() ? parseAmountToCents(amounts.color_amount_cents) : 0;
    const careAmount = amounts.care_amount_cents.trim() ? parseAmountToCents(amounts.care_amount_cents) : 0;
    const otherAmount = amounts.other_amount_cents.trim() ? parseAmountToCents(amounts.other_amount_cents) : 0;
    if ([haircutAmount, permAmount, colorAmount, careAmount, otherAmount].some((amount) => amount === null)) {
      setError("金额请填写为非负数，最多保留两位小数。");
      return;
    }
    if (![haircutAmount, permAmount, colorAmount, careAmount, otherAmount].some((amount) => Number(amount) > 0) && !serviceName.trim()) {
      setError("请填写服务项目名称，或至少填写一个项目金额。");
      return;
    }
    setBusy(true);
    try {
      await onSave({
        service_date: localDateTime(serviceDate),
        services: serviceName.trim() ? [serviceName.trim()] : [],
        notes: notes.trim() || null,
        hair_type: hairType.trim() || null,
        hair_volume: hairVolume.trim() || null,
        scalp_condition: scalpCondition.trim() || null,
        style_preferences: stylePreferences.trim() || null,
        perm_rod: permRod.trim() || null,
        perm_product: permProduct.trim() || null,
        softening_minutes: softeningMinutes ? Number(softeningMinutes) : null,
        heat_minutes: heatMinutes ? Number(heatMinutes) : null,
        color_formula: colorFormula.trim() || null,
        peroxide_strength: peroxideStrength.trim() || null,
        treatment: treatment.trim() || null,
        operation_notes: operationNotes.trim() || null,
        result_feedback: resultFeedback.trim() || null,
        next_service_advice: nextAdvice.trim() || null,
        haircut_amount_cents: haircutAmount ?? 0,
        perm_amount_cents: permAmount ?? 0,
        color_amount_cents: colorAmount ?? 0,
        care_amount_cents: careAmount ?? 0,
        other_amount_cents: otherAmount ?? 0,
        follow_up_at: followUpDate ? localDateTime(followUpDate) : null,
        next_perm_at: nextPermDate ? localDateTime(nextPermDate) : null,
        next_color_at: nextColorDate ? localDateTime(nextColorDate) : null
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存服务记录失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`记录服务 · ${customer.full_name}`} onClose={onClose}>
      <form className="stack-form service-form" onSubmit={(event) => void submit(event)}>
        {error && <div className="notice error-notice" role="alert">{error}</div>}
        <label>到店时间<input type="datetime-local" required value={serviceDate} onChange={(event) => setServiceDate(event.target.value)} /></label>
        <label>本次服务项目<input value={serviceName} onChange={(event) => setServiceName(event.target.value)} placeholder="例如：剪发、烫发、补染" /></label>
        <div className="service-amount-grid">
          {serviceAmountFields.map(({ key, label }) => (
            <label key={key}>{label}（元）<input type="number" inputMode="decimal" min="0" step="0.01" value={amounts[key]} onChange={(event) => setAmounts((current) => ({ ...current, [key]: event.target.value }))} placeholder="选填" /></label>
          ))}
        </div>
        <div className="service-form-section"><strong>发质与方案</strong>
          <label>发质<input value={hairType} onChange={(event) => setHairType(event.target.value)} placeholder="选填" /></label>
          <label>发量<input value={hairVolume} onChange={(event) => setHairVolume(event.target.value)} placeholder="选填" /></label>
          <label>头皮情况<input value={scalpCondition} onChange={(event) => setScalpCondition(event.target.value)} placeholder="选填" /></label>
          <label>发型偏好或方案<textarea value={stylePreferences} onChange={(event) => setStylePreferences(event.target.value)} rows={2} placeholder="选填" /></label>
        </div>
        <div className="service-form-section"><strong>技术记录</strong>
          <label>烫发药水<input value={permProduct} onChange={(event) => setPermProduct(event.target.value)} placeholder="选填" /></label>
          <label>杠子或操作方式<input value={permRod} onChange={(event) => setPermRod(event.target.value)} placeholder="选填" /></label>
          <label>软化时间（分钟）<input type="number" min="0" step="1" value={softeningMinutes} onChange={(event) => setSofteningMinutes(event.target.value)} placeholder="选填" /></label>
          <label>加热时间（分钟）<input type="number" min="0" step="1" value={heatMinutes} onChange={(event) => setHeatMinutes(event.target.value)} placeholder="选填" /></label>
          <label>染发配方<input value={colorFormula} onChange={(event) => setColorFormula(event.target.value)} placeholder="选填" /></label>
          <label>双氧浓度<input value={peroxideStrength} onChange={(event) => setPeroxideStrength(event.target.value)} placeholder="选填" /></label>
          <label>护理项目<input value={treatment} onChange={(event) => setTreatment(event.target.value)} placeholder="选填" /></label>
          <label>操作记录<textarea value={operationNotes} onChange={(event) => setOperationNotes(event.target.value)} rows={2} placeholder="选填" /></label>
        </div>
        <label>顾客反馈<textarea value={resultFeedback} onChange={(event) => setResultFeedback(event.target.value)} rows={2} placeholder="选填" /></label>
        <label>注意事项和备注<textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} placeholder="选填" /></label>
        <label>后续服务建议<textarea value={nextAdvice} onChange={(event) => setNextAdvice(event.target.value)} rows={2} placeholder="例如：建议 6 周后补色" /></label>
        <label>建议回访日期<input type="date" value={followUpDate} onChange={(event) => setFollowUpDate(event.target.value)} /></label>
        <label>下次建议烫发日期<input type="date" value={nextPermDate} onChange={(event) => setNextPermDate(event.target.value)} /></label>
        <label>下次建议染发日期<input type="date" value={nextColorDate} onChange={(event) => setNextColorDate(event.target.value)} /></label>
        <p className="security-caption">金额用于服务记录和后续统计，不会自动扣会员余额；扣卡仍需使用独立消费记账。回访日期目前只保存计划，不会自动提醒。照片/视频记录后续加入。</p>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose}>取消</button><button className="primary-button" disabled={busy}>{busy ? "保存中…" : "保存服务记录"}</button></div>
      </form>
    </Modal>
  );
}

function TransactionForm({ kind, customer, onClose, onSubmit }: {
  kind: LedgerKind;
  customer: Customer;
  onClose: () => void;
  onSubmit: (amountCents: number, paymentMethod: PaymentMethod, note: string, idempotencyKey: string, confirmDuplicate: boolean, kind: LedgerKind) => Promise<void>;
}) {
  const [operationKind, setOperationKind] = useState(kind);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(kind === "charge" ? "member_balance" : "wechat");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState(false);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const [pendingLoaded, setPendingLoaded] = useState(false);
  const [pendingError, setPendingError] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());
  useEffect(() => {
    let active = true;
    void getPendingLedgerTransaction(customer.id).then((pending) => {
      if (!active) return;
      if (pending) {
        setOperationKind(pending.kind);
        setIdempotencyKey(pending.idempotency_key);
        setAmount((pending.amount_cents / 100).toFixed(2));
        setPaymentMethod(pending.payment_method);
        setNote(pending.note);
        setSubmitted(true);
      }
    }).catch((reason: unknown) => {
      if (active) setPendingError(reason instanceof Error ? reason.message : "无法读取待核对交易。");
    }).finally(() => {
      if (active) setPendingLoaded(true);
    });
    return () => { active = false; };
  }, [customer.id]);
  const amountCents = Math.round(Number(amount) * 100);
  const valid = Number.isFinite(amountCents) && amountCents > 0;
  const nextBalance = operationKind === "charge" ? customer.balance_cents - amountCents : customer.balance_cents + amountCents;
  const sufficient = operationKind !== "charge" || amountCents <= customer.balance_cents;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!pendingLoaded || pendingError || !valid || !sufficient || (!submitted && !confirmed) || (duplicateWarning && !confirmDuplicate)) return;
    setBusy(true);
    setSubmitted(true);
    try {
      await onSubmit(amountCents, paymentMethod, note.trim(), idempotencyKey, confirmDuplicate, operationKind);
    } catch (reason) {
      if (reason instanceof Error && /Potential duplicate transaction/i.test(reason.message)) {
        setDuplicateWarning(true);
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={operationKind === "charge" ? "会员消费" : "会员充值"} onClose={onClose}>
      <form className="stack-form" onSubmit={(event) => void submit(event)}>
        {pendingError && <div className="notice error-notice">{pendingError}</div>}
        {!pendingLoaded && <div className="notice neutral-notice">正在检查是否有待核对的交易…</div>}
        {submitted && pendingLoaded && !pendingError && <div className="notice warning-notice">发现一笔未确认结果的交易。为避免重复记账，请用相同内容重试完成核对。</div>}
        {duplicateWarning && <label className="confirm-check duplicate-check"><input type="checkbox" checked={confirmDuplicate} onChange={(event) => setConfirmDuplicate(event.target.checked)} />我确认这是另一笔真实交易，继续记账</label>}
        <div className="form-customer"><Initial name={customer.full_name} /><span><b>{customer.full_name}</b><small>当前余额 {formatMoney(customer.balance_cents)}</small></span></div>
        <label>金额（元）<input type="number" inputMode="decimal" step="0.01" min="0.01" required autoFocus disabled={submitted} value={amount} onChange={(event) => { setAmount(event.target.value); setConfirmed(false); }} placeholder="0.00" /></label>
        {valid && <div className={`balance-preview ${sufficient ? "" : "danger-text"}`}>记账后余额　{formatMoney(nextBalance)}{!sufficient && " · 余额不足"}</div>}
        {operationKind === "recharge" && <label>收款方式<select disabled={submitted} value={paymentMethod} onChange={(event) => { setPaymentMethod(event.target.value as PaymentMethod); setConfirmed(false); }}><option value="wechat">微信</option><option value="cash">现金</option><option value="other">其他</option></select></label>}
        <label>备注（选填）<input disabled={submitted} value={note} onChange={(event) => setNote(event.target.value)} placeholder={operationKind === "charge" ? "消费项目" : "充值说明"} /></label>
        {!submitted && <label className="confirm-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />我已核对顾客和金额，确认{operationKind === "charge" ? "扣款" : "充值"}</label>}
        <p className="security-caption">此操作必须联网，由服务器原子核验和记账。失败时不会显示成功。</p>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose}>关闭</button><button className="primary-button" disabled={busy || !pendingLoaded || Boolean(pendingError) || !valid || !sufficient || (!submitted && !confirmed) || (duplicateWarning && !confirmDuplicate)}>{busy ? "等待服务器核验…" : duplicateWarning ? "确认另一笔真实交易" : submitted ? "重试核对同一笔交易" : "确认记账"}</button></div>
      </form>
    </Modal>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-grabber" />
        <div className="modal-heading"><h2>{title}</h2><button className="close-button" onClick={onClose} aria-label="关闭">×</button></div>
        {children}
      </section>
    </div>
  );
}

function Initial({ name, large = false }: { name: string; large?: boolean }) {
  return <span className={`customer-initial ${large ? "large-initial" : ""}`}>{name.slice(0, 1)}</span>;
}

function maskPhone(phone: string): string {
  return phone.replace(/^(\d{3})\d+(\d{4})$/, "$1****$2");
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return <div className="empty-state"><span className="empty-symbol">⌕</span><strong>{title}</strong><p>{detail}</p></div>;
}

export default App;
