import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { decryptTextBackup, encryptTextBackup, validateTextBackup, type BackupSummary, type TextBackup } from "./backup";
import { customerCache, type PendingTransaction } from "./db";
import { applyLedgerTransaction, completeServiceFollowUp, createAppointment, createCustomer, createGuestAppointment, createServiceRecord, exportTextBackup, getCustomerMediaUrl, getPendingLedgerTransaction, listCustomerMedia, loadAppointmentsForDay, loadCustomerAppointments, loadCustomerCharges, loadCustomerFollowUpHistory, loadCustomers, loadMonthlyRecharges, loadReminderRecordsWithStatus, loadReminderServiceRecords, loadServiceRecords, restoreTextBackup, updateAppointmentStatus, updateCustomer, type CustomerMedia } from "./data";
import { appointmentArrivalTiming, calculateDiscountedCents, calculateDueReminders, effectiveMemberDiscount, formatMoney, isLowMemberBalance, isWithinAppointmentWindow, parseAmountToCents, parseTextAssistantCommand, parseTextChargeCommand, reminderCategories, shiftAppointmentDay, summarizeCustomerServiceCategories, summarizeMemberCharges, summarizeMonthlyRecharges, summarizeServiceCategories, summarizeServiceVisits, type ReminderCategory, type ReminderRules } from "./logic";
import { isSupabaseConfigured, supabase } from "./supabase";
import type { Appointment, AppointmentStatus, Customer, FollowUpHistory, LedgerKind, MemberCardType, NewCustomer, NewGuestAppointment, NewServiceRecord, PaymentMethod, ReminderServiceRecord, ServiceRecord, TextAssistantCommand, TextChargePreview } from "./types";

type Page = "home" | "customers" | "assistant" | "appointments" | "invites" | "settings";

const pageNames: Record<Page, string> = {
  home: "工作台",
  customers: "顾客",
  assistant: "文字助手",
  appointments: "预约",
  invites: "待邀约",
  settings: "我的"
};

const emptyReminderRules: ReminderRules = { haircut: "", perm: "", color: "", care: "" };
const memberCardTypeOptions: { value: MemberCardType; label: string }[] = [
  { value: "discount_1500", label: "1500 元卡 · 8 折" },
  { value: "discount_3000", label: "3000 元卡 · 7 折" },
  { value: "discount_5000", label: "5000 元卡 · 6 折" },
  { value: "discount_10000", label: "10000 元卡 · 5 折" },
  { value: "other", label: "其他 · 自定义金额" },
  { value: "original_price", label: "原价消费卡 · 不打折" },
  { value: "bonus_500", label: "500 送 500 · 不打折" },
  { value: "haircut_count", label: "剪发次卡 · 自定义金额和次数" }
];

const fixedMemberCardTerms: Partial<Record<MemberCardType, { amountCents: number; discountPercent: number }>> = {
  discount_1500: { amountCents: 150_000, discountPercent: 80 },
  discount_3000: { amountCents: 300_000, discountPercent: 70 },
  discount_5000: { amountCents: 500_000, discountPercent: 60 },
  discount_10000: { amountCents: 1_000_000, discountPercent: 50 },
  bonus_500: { amountCents: 50_000, discountPercent: 100 }
};

function memberCardTypeForDiscount(discount: number | null | undefined): MemberCardType {
  if (discount === 80) return "discount_1500";
  if (discount === 70) return "discount_3000";
  if (discount === 60) return "discount_5000";
  if (discount === 50) return "discount_10000";
  return "other";
}

function memberCardTypeLabel(type: MemberCardType | undefined): string {
  return memberCardTypeOptions.find((option) => option.value === type)?.label ?? "其他";
}

function memberDiscountLabel(discountPercent: number | null): string {
  return discountPercent === null || discountPercent === 100 ? "原价" : `${discountPercent / 10} 折`;
}

function customerFilterDiscount(customer: Customer): number | null {
  return customer.member_card_type === "original_price" ? 100 : customer.discount_percent;
}

function getFixedMemberCardTerms(type: MemberCardType): { amountCents: number; discountPercent: number } | null {
  return fixedMemberCardTerms[type] ?? null;
}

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
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(!isSupabaseConfigured);
  const [authError, setAuthError] = useState("");

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    let receivedAuthEvent = false;
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      receivedAuthEvent = true;
      setAuthError("");
      setSession(nextSession);
      setAuthReady(true);
    });
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active || receivedAuthEvent) return;
      setSession(data.session);
      setAuthError(error ? `读取登录状态失败：${error.message}` : "");
      setAuthReady(true);
    }).catch((reason: unknown) => {
      if (!active || receivedAuthEvent) return;
      setAuthError(reason instanceof Error ? `读取登录状态失败：${reason.message}` : "读取登录状态失败。");
      setAuthReady(true);
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  if (isSupabaseConfigured && !authReady) return <LoadingScreen />;
  if (isSupabaseConfigured && !session) return <AuthScreen initialError={authError} />;
  return <Workspace key={session?.user.id ?? "demo"} session={session} />;
}

function Workspace({ session }: { session: Session | null }) {
  const [page, setPage] = useState<Page>("home");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [customerType, setCustomerType] = useState<"member" | "non_member">("member");
  const [lowBalanceOnly, setLowBalanceOnly] = useState(false);
  const [selected, setSelected] = useState<Customer | null>(null);
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [showEditCustomer, setShowEditCustomer] = useState(false);
  const [customerPrefill, setCustomerPrefill] = useState<Partial<Pick<NewCustomer, "full_name" | "discount_percent">>>({});
  const [pendingTextRechargeCents, setPendingTextRechargeCents] = useState<number | null>(null);
  const [initialTransactionAmountCents, setInitialTransactionAmountCents] = useState<number | null>(null);
  const [initialTransactionDiscountPercent, setInitialTransactionDiscountPercent] = useState<number | null>(null);
  const [initialTransactionNote, setInitialTransactionNote] = useState("");
  const [transactionKind, setTransactionKind] = useState<LedgerKind | null>(null);
  const [assistantText, setAssistantText] = useState("");
  const [assistantMessage, setAssistantMessage] = useState("");
  const [assistantPreview, setAssistantPreview] = useState<TextChargePreview | null>(null);
  const [assistantAttempted, setAssistantAttempted] = useState(false);
  const [inviteDays, setInviteDays] = useState<number | null>(null);
  const [appointmentPrefillId, setAppointmentPrefillId] = useState<string | null>(null);
  const [openAppointmentOnNavigation, setOpenAppointmentOnNavigation] = useState(false);
  const [reminderRules, setReminderRules] = useState<ReminderRules>(emptyReminderRules);
  const [reminderRulesOwner, setReminderRulesOwner] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const scrollPositions = useRef<Partial<Record<Page, number>>>({});

  useEffect(() => {
    let active = true;
    void loadCustomers().then((result) => {
      if (!active) return;
      setCustomers(result.customers);
      setOffline(result.offline);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "读取顾客资料失败。");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 3200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    const userId = session?.user.id;
    if (!userId) return;
    setReminderRulesOwner(null);
    try {
      const saved = localStorage.getItem(`zhichao-reminder-rules:${userId}`);
      if (!saved) {
        setReminderRules(emptyReminderRules);
      } else {
        const parsed: unknown = JSON.parse(saved);
        if (!parsed || typeof parsed !== "object") throw new Error("提醒设置格式无效。");
        const record = parsed as Record<string, unknown>;
        const validated = { ...emptyReminderRules };
        for (const { key } of reminderCategories) {
          const value = record[key];
          if (typeof value === "string" && (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 3650 || value === "")) {
            validated[key] = value;
          } else if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 3650) {
            validated[key] = String(value);
          }
        }
        setReminderRules(validated);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取提醒设置。");
      setReminderRules(emptyReminderRules);
    }
    setReminderRulesOwner(userId);
  }, [session?.user.id]);

  useEffect(() => {
    const userId = session?.user.id;
    if (!userId || reminderRulesOwner !== userId) return;
    try {
      localStorage.setItem(`zhichao-reminder-rules:${userId}`, JSON.stringify(reminderRules));
    } catch {
      setError("无法保存本机提醒设置，请检查浏览器存储空间。");
    }
  }, [reminderRules, reminderRulesOwner, session?.user.id]);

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
    setCustomerType(customer.customer_type === "non_member" ? "non_member" : "member");
    setSelected(customer);
  }

  function openLowBalanceCustomers() {
    setCustomerType("member");
    setLowBalanceOnly(true);
    setSearch("");
    navigateTo("customers");
  }

  function openAppointmentForCustomer(customerId: string) {
    setAppointmentPrefillId(customerId);
    setOpenAppointmentOnNavigation(true);
    setSelected(null);
    setPage("appointments");
  }

  const filteredCustomers = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return customers.filter((customer) =>
      !query || [customer.full_name, customer.wechat_name, customer.wechat_note, customer.phone]
        .some((value) => value?.toLocaleLowerCase().includes(query))
    );
  }, [customers, search]);

  const lowBalanceCustomerIds = useMemo(() => {
    return new Set(customers.filter((customer) => customer.customer_type !== "non_member"
      && isLowMemberBalance(
        customer.balance_cents,
        customer.member_card_amount_cents === undefined
          ? getFixedMemberCardTerms(memberCardTypeForDiscount(customer.discount_percent))?.amountCents
          : customer.member_card_amount_cents
      )).map((customer) => customer.id));
  }, [customers]);

  async function handleNewCustomer(input: NewCustomer, openingBalance?: { cents: number; requestId: string }) {
    try {
      const customer = await createCustomer(input, openingBalance);
      setCustomers((current) => [customer, ...current]);
      setShowNewCustomer(false);
      setCustomerPrefill({});
      const rechargeAmountCents = pendingTextRechargeCents;
      setPendingTextRechargeCents(null);
      if (rechargeAmountCents !== null) {
        setSelected(customer);
        setInitialTransactionAmountCents(rechargeAmountCents);
        setTransactionKind("recharge");
        setToast("会员资料已保存，请核对续费金额并确认记账");
      } else {
        setToast("顾客档案已保存");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存顾客失败。");
      throw reason;
    }
  }

  async function handleUpdateCustomer(input: NewCustomer) {
    if (!selected) return;
    try {
      const customer = await updateCustomer(selected.id, input, selected.updated_at);
      setCustomers((current) => current.map((item) => item.id === customer.id ? customer : item));
      setSelected(customer);
      setShowEditCustomer(false);
      setError("");
      setToast("顾客资料已更新");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "修改顾客资料失败。");
      throw reason;
    }
  }

  async function handleTransaction(kind: LedgerKind, amountCents: number, paymentMethod: PaymentMethod, note: string, idempotencyKey: string, confirmDuplicate: boolean, updateDiscount: boolean, discountPercent: number | null, originalAmountCents: number | null, appliedDiscountPercent: number | null) {
    if (!selected) return;
    try {
      const result = await applyLedgerTransaction(selected.id, kind, amountCents, paymentMethod, note, idempotencyKey, confirmDuplicate, updateDiscount, discountPercent, originalAmountCents, appliedDiscountPercent);
      const updated = { ...selected, balance_cents: result.balanceCents, discount_percent: result.discountPercent };
      setSelected(updated);
      setCustomers((current) => current.map((customer) => customer.id === updated.id ? updated : customer));
      closeTransaction();
      setError("");
      setToast(kind === "charge" ? "消费流水已核验并记账" : "充值流水已核验并记账");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "交易未能完成，请核对流水。");
      throw reason;
    }
  }

  async function handleSignOut() {
    if (!supabase) return;
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
    } catch (reason) {
      setError(reason instanceof Error ? `退出登录失败：${reason.message}` : "退出登录失败，请重试。");
    }
  }

  function runTextCommand(text: string) {
    setAssistantMessage("");
    const command: TextAssistantCommand | null = parseTextAssistantCommand(text);
    if (command?.type === "create_customer") {
      openNewCustomerFromText(command);
      return;
    }
    if (command?.type === "overdue_customers") {
      openInvitePage(command.days);
      return;
    }
    const preview = parseTextChargeCommand(text);
    if (preview) {
      const matches = customers.filter((customer) => customer.customer_type !== "non_member" &&
        [customer.full_name, customer.wechat_name, customer.wechat_note]
          .some((value) => value?.trim() === preview.customerName));
      const originalCard = matches.length === 1 && matches[0].member_card_type === "original_price";
      setAssistantText(text);
      setAssistantPreview(originalCard ? { ...preview, discountPercent: 100, amountCents: preview.originalCents } : preview);
      if (originalCard) setAssistantMessage("该会员使用原价消费卡，本次按原价计算。");
      setAssistantAttempted(true);
      return;
    }
    setAssistantMessage("暂时无法安全识别这条需求。请补充顾客姓名、项目、原价和折扣，或直接使用顾客资料、预约和待邀约页面。");
  }

  function handleAssistantParse() {
    setAssistantAttempted(true);
    setAssistantPreview(null);
    setAssistantMessage("");
    if (assistantText.trim()) runTextCommand(assistantText.trim());
  }

  function continueWithTextCharge(preview: TextChargePreview) {
    const matches = customers.filter((customer) => customer.customer_type !== "non_member" &&
      [customer.full_name, customer.wechat_name, customer.wechat_note]
        .some((value) => value?.trim() === preview.customerName)
    );
    if (matches.length !== 1) {
      setAssistantMessage(matches.length > 1
        ? "匹配到多位同名顾客，请先从顾客列表选择正确的会员。"
        : "没有找到这位顾客，请检查姓名后再试。");
      return;
    }
    setSelected(matches[0]);
    setInitialTransactionAmountCents(preview.originalCents);
    setInitialTransactionDiscountPercent(preview.discountPercent);
    setInitialTransactionNote(preview.serviceName);
    setTransactionKind("charge");
    setToast("请核对原价、折扣、折后金额和余额变化后确认");
  }

  function handleAssistantConfirm() {
    if (!assistantPreview) return;
    continueWithTextCharge(assistantPreview);
  }

  function closeTransaction() {
    setTransactionKind(null);
    setInitialTransactionAmountCents(null);
    setInitialTransactionDiscountPercent(null);
    setInitialTransactionNote("");
  }

  function resetAssistantTransactionPrefill() {
    setInitialTransactionDiscountPercent(null);
    setInitialTransactionNote("");
  }

  function handleChargeFromCustomer() {
    resetAssistantTransactionPrefill();
    setTransactionKind("charge");
  }

  function handleRechargeFromCustomer() {
    resetAssistantTransactionPrefill();
    setTransactionKind("recharge");
  }

  function openTextAssistant() {
    setAssistantMessage("");
    setPage("assistant");
  }

  function openInvitePage(days: number | null) {
    setInviteDays(days);
    setSelected(null);
    setPage("invites");
    setToast(days ? `正在查找超过 ${days} 天未到店的顾客` : "正在查找待邀约顾客");
  }

  function openNewCustomerFromText(command: Extract<TextAssistantCommand, { type: "create_customer" }>) {
    setCustomerPrefill({ full_name: command.fullName, discount_percent: command.discountPercent });
    setPendingTextRechargeCents(command.rechargeAmountCents);
    setSelected(null);
    setPage("customers");
    setShowNewCustomer(true);
    setToast("已整理会员资料，请核对后手动保存");
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-mark" aria-hidden="true">O</div>
        <div className="brand-copy">
          <strong>ONE HAIR顾客经营</strong>
          <span>发型师工作台</span>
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
            key={selected.id}
            customer={selected}
            readOnly={!isSupabaseConfigured || offline}
            onBack={() => setSelected(null)}
            onEdit={() => setShowEditCustomer(true)}
            onAppointment={() => openAppointmentForCustomer(selected.id)}
            onRecharge={handleRechargeFromCustomer}
            onCharge={handleChargeFromCustomer}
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
            {page === "home" && <HomePage customers={customers} lowBalanceCustomerIds={lowBalanceCustomerIds} readOnly={!isSupabaseConfigured || offline} onOpenCustomers={() => navigateTo("customers")} onOpenLowBalanceCustomers={openLowBalanceCustomers} onOpenAppointments={() => navigateTo("appointments")} onSelect={openCustomer} />}
            {page === "customers" && (
              <CustomersPage
                customers={lowBalanceOnly
                  ? filteredCustomers.filter((customer) => lowBalanceCustomerIds.has(customer.id))
                  : filteredCustomers}
                allCustomers={customers}
                customerType={customerType}
                lowBalanceOnly={lowBalanceOnly}
                lowBalanceCustomerIds={lowBalanceCustomerIds}
                onClearLowBalance={() => setLowBalanceOnly(false)}
                onCustomerType={(type) => { setCustomerType(type); setLowBalanceOnly(false); }}
                search={search}
                onSearch={setSearch}
                onSelect={openCustomer}
                readOnly={!isSupabaseConfigured || offline}
                onAdd={() => setShowNewCustomer(true)}
              />
            )}
            {page === "assistant" && (
              <TextAssistantPage
                text={assistantText}
                message={assistantMessage}
                preview={assistantPreview}
                attempted={assistantAttempted}
                onText={(value) => { setAssistantText(value); setAssistantPreview(null); setAssistantAttempted(false); setAssistantMessage(""); }}
                onParse={handleAssistantParse}
                onConfirm={handleAssistantConfirm}
              />
            )}
            {page === "appointments" && (
              <AppointmentsPage
                customers={customers}
                onGuestCreated={(customer, cacheWarning) => {
                  setCustomers((current) => [customer, ...current.filter((item) => item.id !== customer.id)]);
                  if (cacheWarning) setError(cacheWarning);
                }}
                readOnly={!isSupabaseConfigured || offline}
                initialCustomerId={appointmentPrefillId}
                openComposer={openAppointmentOnNavigation}
                onComposerClosed={() => { setOpenAppointmentOnNavigation(false); setAppointmentPrefillId(null); }}
              />
            )}
            {page === "invites" && (
              <InvitesPage
                customers={customers}
                commandDays={inviteDays}
                reminderRules={reminderRules}
                readOnly={!isSupabaseConfigured || offline}
                onSelect={openCustomer}
              />
            )}
            {page === "settings" && (
              <SettingsPage
                configured={isSupabaseConfigured}
                email={session?.user.email ?? null}
                userId={session?.user.id ?? null}
                onRestored={async () => {
                  if (!session?.user.id) throw new Error("登录账号不可用。");
                  await customerCache.customers.where("user_id").equals(session.user.id).delete();
                  const result = await loadCustomers();
                  if (result.offline) throw new Error("无法联网刷新顾客列表。");
                  setCustomers(result.customers);
                  setOffline(false);
                }}
                reminderRules={reminderRules}
                onReminderRuleChange={(category, value) => setReminderRules((current) => ({ ...current, [category]: value }))}
                onSignOut={() => void handleSignOut()}
              />
            )}
          </>
        )}
      </main>

      <nav className="bottom-nav" aria-label="主导航">
        {(["home", "customers", "assistant", "appointments", "invites", "settings"] as Page[]).map((item) => (
          <button
            key={item}
            className={`nav-item ${page === item && !selected ? "active" : ""} ${item === "assistant" ? "voice-nav" : ""}`}
            onClick={() => {
              if (item === "assistant") {
                openTextAssistant();
              } else {
                if (item === "invites") setInviteDays(null);
                if (item === "appointments") {
                  setAppointmentPrefillId(null);
                  setOpenAppointmentOnNavigation(false);
                }
                navigateTo(item);
              }
            }}
          >
            <span className="nav-icon" aria-hidden="true">{navIcons[item]}</span>
            <span>{pageNames[item]}</span>
          </button>
        ))}
      </nav>

      {showNewCustomer && <CustomerForm
        prefill={customerPrefill}
        readOnly={!isSupabaseConfigured || offline}
        onClose={() => {
          setShowNewCustomer(false);
          setCustomerPrefill({});
          setPendingTextRechargeCents(null);
        }}
        onSave={handleNewCustomer}
      />}
      {showEditCustomer && selected && <CustomerForm initialCustomer={selected} readOnly={!isSupabaseConfigured || offline} onClose={() => setShowEditCustomer(false)} onSave={handleUpdateCustomer} />}
      {transactionKind && selected && (
        <TransactionForm
          kind={transactionKind}
          customer={selected}
          readOnly={!isSupabaseConfigured || offline}
          initialAmountCents={initialTransactionAmountCents}
          initialDiscountPercent={transactionKind === "charge" ? initialTransactionDiscountPercent : null}
          initialNote={initialTransactionNote}
          onClose={closeTransaction}
          onSubmit={(amount, paymentMethod, note, key, confirmDuplicate, kind, updateDiscount, discountPercent, originalAmount, appliedDiscount) => handleTransaction(kind, amount, paymentMethod, note, key, confirmDuplicate, updateDiscount, discountPercent, originalAmount, appliedDiscount)}
        />
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

const navIcons: Record<Page, string> = {
  home: "⌂",
  customers: "♙",
  assistant: "⌨",
  appointments: "▦",
  invites: "♡",
  settings: "⋯"
};

function LoadingScreen() {
  return <div className="loading-screen"><div className="spinner" /><p>正在打开顾客工作台…</p></div>;
}

function AuthScreen({ initialError }: { initialError: string }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState(initialError);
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
        options: { emailRedirectTo: new URL(import.meta.env.BASE_URL, window.location.origin).href }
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
      options: { emailRedirectTo: new URL(import.meta.env.BASE_URL, window.location.origin).href }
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

function HomePage({ customers, lowBalanceCustomerIds, readOnly, onOpenCustomers, onOpenLowBalanceCustomers, onOpenAppointments, onSelect }: {
  customers: Customer[];
  lowBalanceCustomerIds: Set<string>;
  readOnly: boolean;
  onOpenCustomers: () => void;
  onOpenLowBalanceCustomers: () => void;
  onOpenAppointments: () => void;
  onSelect: (customer: Customer) => void;
}) {
  const lowBalance = lowBalanceCustomerIds.size;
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
        <button className="metric-card" onClick={onOpenLowBalanceCustomers}>
          <span>余额偏低</span><strong>{lowBalance}</strong><small>余额 ≤ 办卡金额的 25%</small>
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
            <span className="recent-trailing">{customer.customer_type === "non_member" ? "非会员" : memberDiscountLabel(effectiveMemberDiscount(customer.member_card_type, customer.discount_percent))}<b>›</b></span>
          </button>
        )) : <EmptyState title="还没有顾客资料" detail="添加顾客后，这里会显示最近到店情况。" />}
      </div>

      <RechargeOverview readOnly={readOnly} />
      <ServiceOverview readOnly={readOnly} />

      <div className="section-heading section-gap">
        <div><h2>今日预约</h2><p>包含取消和爽约记录，具体状态见下方</p></div>
        <button className="text-button" onClick={onOpenAppointments}>查看日程　→</button>
      </div>
      <TodayAppointments readOnly={readOnly} onOpenAppointments={onOpenAppointments} />
      <p className="settings-note">回访和邀约请查看“待邀约”；不会自动发送消息。</p>
    </section>
  );
}

function TodayAppointments({ readOnly, onOpenAppointments }: { readOnly: boolean; onOpenAppointments: () => void }) {
  const [day, setDay] = useState(localDateInput);
  const [refresh, setRefresh] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(!readOnly);
  const [error, setError] = useState("");

  useEffect(() => {
    const updateDay = () => setDay(localDateInput());
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        setOnline(navigator.onLine);
        updateDay();
        setRefresh((current) => current + 1);
      }
    };
    const onNetworkChange = () => {
      setOnline(navigator.onLine);
      updateDay();
    };
    const timer = window.setInterval(updateDay, 60000);
    window.addEventListener("focus", onVisible);
    window.addEventListener("online", onNetworkChange);
    window.addEventListener("offline", onNetworkChange);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("online", onNetworkChange);
      window.removeEventListener("offline", onNetworkChange);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    let active = true;
    setAppointments([]);
    setError("");
    if (readOnly || !online) {
      setLoading(false);
      return () => { active = false; };
    }
    setLoading(true);
    void loadAppointmentsForDay(day).then((items) => {
      if (active) setAppointments(items);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "读取今日预约失败。");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [day, readOnly, online, refresh]);

  if (readOnly || !online) return <p className="muted">演示或离线状态无法查看今日预约，请确认配置和网络后刷新。</p>;
  if (loading) return <div className="loading-line">正在读取今日预约…</div>;
  if (error) return <div className="notice error-notice" role="alert">今日预约读取失败：{error} <button className="text-button" onClick={() => setRefresh((current) => current + 1)}>重试</button></div>;
  if (!appointments.length) return <EmptyState title="今天暂无预约" detail="可在预约日程中添加。" />;
  return <div className="customer-stack">
    {appointments.slice(0, 3).map((appointment) => <button className="recent-customer" key={appointment.id} onClick={onOpenAppointments}>
      <span className="recent-main"><strong>{new Date(appointment.starts_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} · {appointment.customer_name}</strong>
        <small>{appointment.services.join("、") || "服务项目未填写"}</small></span>
      <span className="recent-trailing">{appointmentStatusLabels[appointment.status]}<b>›</b></span>
    </button>)}
    {appointments.length > 3 && <button className="text-button" onClick={onOpenAppointments}>查看全部 {appointments.length} 条预约 →</button>}
  </div>;
}

function ServiceCategoryGrid({ totals, days }: { totals: ReturnType<typeof summarizeServiceCategories>; days?: ReturnType<typeof summarizeCustomerServiceCategories>["days"] }) {
  const categories = [
    { label: "剪发", amount: totals.haircut, days: days?.haircut },
    { label: "烫发", amount: totals.perm, days: days?.perm },
    { label: "染发", amount: totals.color, days: days?.color },
    { label: "护理", amount: totals.care, days: days?.care },
    { label: "其他", amount: totals.other, days: days?.other }
  ];
  return <div className="service-category-grid">
    {categories.map(({ label, amount, days: categoryDays }) => <div key={label}>
      <span>{label}</span>
      <strong>{formatMoney(amount)}</strong>
      {totals.total > 0 && <small>占 {(amount / totals.total * 100).toFixed(1)}%</small>}
      {categoryDays !== undefined && <small>已记录 {categoryDays} 天</small>}
    </div>)}
  </div>;
}

function ServiceOverview({ readOnly }: { readOnly: boolean }) {
  const [summary, setSummary] = useState<ReturnType<typeof summarizeServiceCategories> | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setSummary(null);
    setError("");
    if (readOnly) {
      setLoadingSummary(false);
      return () => { active = false; };
    }
    setLoadingSummary(true);
    void loadReminderServiceRecords().then((records) => {
      const totals = summarizeServiceCategories(records);
      if (active) setSummary(totals);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "读取服务项目统计失败。");
    }).finally(() => {
      if (active) setLoadingSummary(false);
    });
    return () => { active = false; };
  }, [readOnly]);

  return <section className="service-history">
    <div className="section-heading"><div><h2>服务项目金额占比</h2><p>全部顾客已录入的分项金额</p></div></div>
    {readOnly && <p className="muted">联网后可查看已记录的服务项目统计。</p>}
    {!readOnly && loadingSummary && <div className="loading-line">正在读取项目统计…</div>}
    {error && <div className="notice error-notice" role="alert">{error}</div>}
    {!readOnly && !loadingSummary && !error && summary && (summary.total > 0
      ? <div className="service-summary">
        <div className="service-summary-total"><span>已录入服务金额合计</span><strong>{formatMoney(summary.total)}</strong></div>
        <ServiceCategoryGrid totals={summary} />
        <p className="settings-note">占比按已录入的服务分项金额计算，包括“其他”；不等同于实收金额或顾客人数占比。</p>
      </div>
      : <EmptyState title="暂无可统计的服务金额" detail="开始填写各服务项目金额后，这里会显示占比；未记录的历史不会补算。" />)}
  </section>;
}

function RechargeOverview({ readOnly }: { readOnly: boolean }) {
  const [day, setDay] = useState(localDateInput);
  const [revision, setRevision] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const [result, setResult] = useState<{ day: string; asOf: Date; totals: ReturnType<typeof summarizeMonthlyRecharges> } | null>(null);
  const [loading, setLoading] = useState(!readOnly);
  const [error, setError] = useState("");

  useEffect(() => {
    const updateDay = () => setDay(localDateInput());
    const refresh = () => {
      if (document.visibilityState === "visible") {
        setOnline(navigator.onLine);
        updateDay();
        setRevision((value) => value + 1);
      }
    };
    const networkChanged = () => { setOnline(navigator.onLine); updateDay(); };
    const timer = window.setInterval(updateDay, 60000);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", networkChanged);
    window.addEventListener("offline", networkChanged);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", networkChanged);
      window.removeEventListener("offline", networkChanged);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  useEffect(() => {
    let active = true;
    setResult(null);
    setError("");
    if (readOnly || !online) {
      setLoading(false);
      return () => { active = false; };
    }
    setLoading(true);
    const asOf = new Date();
    void loadMonthlyRecharges(asOf).then((records) => {
      const totals = summarizeMonthlyRecharges(records, asOf);
      if (active) setResult({ day, asOf, totals });
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "读取充值统计失败。");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [day, readOnly, online, revision]);

  return <section className="service-history">
    <div className="section-heading"><div><h2>本月会员充值流水</h2><p>仅统计已记录的会员充值</p></div></div>
    {(readOnly || !online) && <p className="muted">演示或离线状态无法查看充值统计，请确认配置和网络后刷新。</p>}
    {!readOnly && online && loading && <div className="loading-line">正在读取充值流水…</div>}
    {!readOnly && online && error && <div className="notice error-notice" role="alert">充值统计读取失败：{error}<button onClick={() => setRevision((value) => value + 1)}>重试</button></div>}
    {!readOnly && online && !loading && !error && result && result.day === day && <div className="service-summary">
      <div className="service-summary-total"><span>本月已记录充值合计</span><strong>{formatMoney(result.totals.total)}</strong></div>
      <div className="service-category-grid">
        <div><span>微信</span><strong>{formatMoney(result.totals.wechat)}</strong></div>
        <div><span>现金</span><strong>{formatMoney(result.totals.cash)}</strong></div>
        <div><span>其他 / 手工</span><strong>{formatMoney(result.totals.other)}</strong></div>
      </div>
      <p className="settings-note">截至 {result.asOf.toLocaleString("zh-CN")}（本机时间）。充值不等于营业收入；不含现金/微信直接消费，未扣退款或冲正，也不包含未记录的历史。读取期间若有新流水，请刷新后核对。</p>
    </div>}
  </section>;
}

function CustomersPage({ customers, allCustomers, customerType, onCustomerType, search, onSearch, onSelect, readOnly, onAdd, lowBalanceOnly, lowBalanceCustomerIds, onClearLowBalance }: {
  customers: Customer[];
  allCustomers: Customer[];
  customerType: "member" | "non_member";
  onCustomerType: (type: "member" | "non_member") => void;
  lowBalanceOnly: boolean;
  lowBalanceCustomerIds: Set<string>;
  onClearLowBalance: () => void;
  search: string;
  onSearch: (value: string) => void;
  onSelect: (customer: Customer) => void;
  readOnly: boolean;
  onAdd: () => void;
}) {
  const [discountFilter, setDiscountFilter] = useState("all");
  useEffect(() => {
    if (lowBalanceOnly) setDiscountFilter("all");
  }, [lowBalanceOnly]);
  const isType = (customer: Customer) => customerType === "non_member" ? customer.customer_type === "non_member" : customer.customer_type !== "non_member";
  const discountOptions = [...new Set(allCustomers.filter(isType).map(customerFilterDiscount))]
    .sort((a, b) => (a ?? 101) - (b ?? 101));
  const visibleCustomers = customers.filter((customer) => isType(customer) &&
    (customerType === "non_member" || discountFilter === "all" || (discountFilter === "none"
      ? customerFilterDiscount(customer) === null
      : customerFilterDiscount(customer) === Number(discountFilter)))
  );
  return (
    <section className="page-section">
      <div className="page-title-row"><div><p className="eyebrow">CUSTOMER BOOK</p><h1>顾客</h1><p className="muted">维护关系，从了解每一位顾客开始。</p></div>
        {isSupabaseConfigured && customerType === "member" && <button className="primary-button add-button" onClick={onAdd} disabled={readOnly}>＋ 新增会员</button>}
      </div>
      <div className="customer-type-tabs" aria-label="顾客类型">
        <button type="button" aria-pressed={customerType === "member"} onClick={() => { onCustomerType("member"); setDiscountFilter("all"); }}>会员 {allCustomers.filter((customer) => customer.customer_type !== "non_member").length}</button>
        <button type="button" aria-pressed={customerType === "non_member"} onClick={() => { onCustomerType("non_member"); setDiscountFilter("all"); }}>非会员 {allCustomers.filter((customer) => customer.customer_type === "non_member").length}</button>
      </div>
      {lowBalanceOnly && <div className="notice neutral-notice">低余额会员：余额不高于办卡金额的 25%。<button onClick={onClearLowBalance}>显示全部会员</button></div>}
      <label className="search-box"><span aria-hidden="true">⌕</span><input value={search} onChange={(event) => onSearch(event.target.value)} placeholder="搜索姓名、微信名或备注" /></label>
      <div className="filter-row">
        <span className="filter-chip selected-chip">符合条件 <b>{visibleCustomers.length}</b></span>
        {customerType === "member" && <label className="filter-chip">折扣
          <select aria-label="按会员折扣筛选" value={discountFilter} onChange={(event) => setDiscountFilter(event.target.value)}>
            <option value="all">全部折扣</option>
            {discountOptions.map((discount) => <option key={discount === null ? "none" : discount} value={discount === null ? "none" : String(discount)}>
              {discount === null ? "未设置折扣" : `${discount / 10} 折`}
            </option>)}
          </select>
        </label>}
      </div>
      <div className="customer-stack customer-list">
        {visibleCustomers.map((customer) => (
          <button className="customer-row" key={customer.id} onClick={() => onSelect(customer)}>
            <Initial name={customer.full_name} />
            <span className="customer-main"><strong>{customer.full_name}</strong><small>{customer.wechat_name || customer.wechat_note || "暂无微信备注"}</small></span>
            <span className="customer-meta">{customerType === "member" ? <><strong>{memberDiscountLabel(effectiveMemberDiscount(customer.member_card_type, customer.discount_percent))}</strong><small>余额 {formatMoney(customer.balance_cents)}{lowBalanceCustomerIds.has(customer.id) ? " · 余额较低" : ""}</small></> : <strong>非会员</strong>}</span>
            <span className="chevron">›</span>
          </button>
        ))}
        {!visibleCustomers.length && <EmptyState title="没有找到顾客" detail={lowBalanceOnly ? "目前没有符合低余额条件的会员。" : search || discountFilter !== "all" ? "试试其他姓名、微信昵称或折扣条件。" : customerType === "non_member" ? "预约时输入姓名并新建非会员后，档案会显示在这里。" : "会员资料会显示在这里。"} />}
      </div>
    </section>
  );
}

function InvitesPage({ customers, commandDays, reminderRules, readOnly, onSelect }: {
  customers: Customer[];
  commandDays: number | null;
  reminderRules: ReminderRules;
  readOnly: boolean;
  onSelect: (customer: Customer) => void;
}) {
  const [records, setRecords] = useState<ReminderServiceRecord[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(true);
  const [error, setError] = useState("");
  const [discountFilter, setDiscountFilter] = useState("all");
  const [statusAvailable, setStatusAvailable] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [followUpToComplete, setFollowUpToComplete] = useState<ReminderServiceRecord | null>(null);
  const [messageCustomer, setMessageCustomer] = useState<Customer | null>(null);

  useEffect(() => {
    const refresh = () => setNow(new Date());
    const interval = window.setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (readOnly) {
      setRecords([]);
      setLoadingRecords(false);
      return () => { active = false; };
    }
    setLoadingRecords(true);
    setError("");
    void loadReminderRecordsWithStatus().then((result) => {
      if (active) {
        setRecords(result.records);
        setStatusAvailable(result.statusAvailable);
      }
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "读取邀约记录失败。");
    }).finally(() => {
      if (active) setLoadingRecords(false);
    });
    return () => { active = false; };
  }, [readOnly]);

  const reminderSummary = useMemo(() => {
    try {
      return { due: calculateDueReminders(customers, records, reminderRules, commandDays, now), error: "" };
    } catch (reason) {
      return { due: [], error: reason instanceof Error ? reason.message : "无法计算邀约提醒。" };
    }
  }, [commandDays, customers, now, records, reminderRules]);

  const discountOptions = [...new Set(customers.filter((customer) => customer.customer_type !== "non_member").map(customerFilterDiscount))]
    .sort((a, b) => (a ?? 101) - (b ?? 101));
  const filteredDueCustomers = reminderSummary.due.filter(({ customer }) => {
    if (discountFilter === "all") return true;
    if (customer.customer_type === "non_member") return false;
    if (discountFilter === "none") return customerFilterDiscount(customer) === null;
    return customerFilterDiscount(customer) === Number(discountFilter);
  });

  return (
    <section className="page-section">
      <p className="eyebrow">CUSTOMER FOLLOW-UP</p>
      <h1>待邀约与回访</h1>
      <p className="muted">{commandDays !== null ? `文字助手筛选：超过 ${commandDays} 天未到店` : "按服务项目周期和已到期回访计划筛选"}</p>
      <label className="invite-filter">按会员折扣筛选
        <select value={discountFilter} onChange={(event) => setDiscountFilter(event.target.value)}>
          <option value="all">全部折扣</option>
          {discountOptions.map((discount) => <option key={discount === null ? "none" : discount} value={discount === null ? "none" : String(discount)}>
            {discount === null ? "未设置折扣" : `${discount / 10} 折`}
          </option>)}
        </select>
      </label>
      {readOnly && <div className="notice neutral-notice">需要联网并应用数据库迁移后，才能查看真实邀约名单。</div>}
      {error && <div className="notice error-notice" role="alert">{error}</div>}
      {reminderSummary.error && <div className="notice error-notice" role="alert">{reminderSummary.error}</div>}
      {!readOnly && loadingRecords && <div className="loading-line">正在计算邀约名单…</div>}
      {!readOnly && !loadingRecords && !error && !reminderSummary.error && (
        <div className="customer-stack invite-list">
          {filteredDueCustomers.map(({ customer, reasons, followUpRecords }) => (
            <div key={customer.id}>
              <button className="customer-row" onClick={() => onSelect(customer)}>
                <Initial name={customer.full_name} />
                <span className="customer-main"><strong>{customer.full_name}</strong><small>{reasons.join(" · ")}</small></span>
                <span className="customer-meta"><strong>{customer.customer_type === "non_member" ? "非会员" : memberDiscountLabel(effectiveMemberDiscount(customer.member_card_type, customer.discount_percent))}</strong><small>{customer.last_visit_at ? `${daysSince(customer.last_visit_at)} 天前到店` : "暂无到店记录"}</small></span>
                <span className="chevron">›</span>
              </button>
              <button className="secondary-button follow-up-action" onClick={() => setMessageCustomer(customer)}>编辑回访话术</button>
              {statusAvailable && followUpRecords.map((record) => <button className="secondary-button follow-up-action" key={record.id} onClick={() => setFollowUpToComplete(record)}>
                待回访 · {record.follow_up_at && new Date(record.follow_up_at).toLocaleDateString("zh-CN")}
              </button>)}
            </div>
          ))}
          {!filteredDueCustomers.length && <EmptyState title="暂时没有符合条件的顾客" detail="可在“我的”中设置各项目提醒天数，或调整折扣筛选。" />}
        </div>
      )}
      {!readOnly && !loadingRecords && !error && !statusAvailable && commandDays === null && <p className="settings-note">数据库尚未更新回访状态；过期计划会继续显示，联系前请核对是否已回访。</p>}
      {!readOnly && commandDays === null && <p className="settings-note">点击待回访可填写总结并确认完成；本页面不会自动发送消息。</p>}
      {messageCustomer && <FollowUpMessageDialog customer={messageCustomer} onClose={() => setMessageCustomer(null)} />}
      {followUpToComplete && <FollowUpDialog record={followUpToComplete} onClose={() => setFollowUpToComplete(null)} onCompleted={(updated) => {
        setRecords((current) => current.map((record) => record.id === updated.id ? { ...record, follow_up_completed_at: updated.follow_up_completed_at } : record));
        setFollowUpToComplete(null);
      }} />}
    </section>
  );
}

function AppointmentsPage({ customers, readOnly, initialCustomerId, openComposer, onComposerClosed, onGuestCreated }: {
  customers: Customer[];
  readOnly: boolean;
  initialCustomerId: string | null;
  openComposer: boolean;
  onComposerClosed: () => void;
  onGuestCreated: (customer: Customer, cacheWarning: string | null) => void;
}) {
  const [day, setDay] = useState(localDateInput());
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loadingAppointments, setLoadingAppointments] = useState(true);
  const [loadedDay, setLoadedDay] = useState<string | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loadRevision, setLoadRevision] = useState(0);
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [updatingAppointmentId, setUpdatingAppointmentId] = useState<string | null>(null);

  useEffect(() => {
    if (openComposer && !readOnly && !loadingAppointments && !loadError && loadedDay === day) setShowForm(true);
  }, [openComposer, readOnly, loadingAppointments, loadError, loadedDay, day]);

  useEffect(() => {
    let active = true;
    setLoadedDay(null);
    setLoadError("");
    setError("");
    if (readOnly || !day) {
      setAppointments([]);
      setLoadingAppointments(false);
      return () => { active = false; };
    }
    setLoadingAppointments(true);
    void loadAppointmentsForDay(day).then((items) => {
      if (active) {
        setAppointments(items);
        setLoadedDay(day);
      }
    }).catch((reason: unknown) => {
      if (active) setLoadError(reason instanceof Error ? reason.message : "读取预约失败。");
    }).finally(() => {
      if (active) setLoadingAppointments(false);
    });
    return () => { active = false; };
  }, [day, readOnly, loadRevision]);

  async function saveAppointment(input: NewGuestAppointment, customerId: string | null, requestId: string) {
    let appointment: Appointment;
    if (customerId) {
      appointment = await createAppointment({ ...input, customer_id: customerId });
    } else {
      const result = await createGuestAppointment(input, requestId);
      appointment = result.appointment;
      onGuestCreated(result.customer, result.cacheWarning);
    }
    const appointmentDay = localDateInput(new Date(appointment.starts_at));
    if (appointmentDay === day) {
      setAppointments((current) => [...current.filter((item) => item.id !== appointment.id), appointment].sort((a, b) => a.starts_at.localeCompare(b.starts_at)));
    } else {
      setDay(appointmentDay);
    }
    setShowForm(false);
    onComposerClosed();
    setError("");
  }

  async function changeStatus(appointment: Appointment, status: AppointmentStatus) {
    setUpdatingAppointmentId(appointment.id);
    try {
      const updated = await updateAppointmentStatus(appointment.id, status, appointment.status);
      setAppointments((current) => current.map((item) => item.id === updated.id ? updated : item));
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "更新预约状态失败。");
    } finally {
      setUpdatingAppointmentId(null);
    }
  }

  return (
    <section className="page-section">
      <p className="eyebrow">APPOINTMENT BOOK</p>
      <div className="page-title-row"><div><h1>预约日程</h1><p className="muted">每天 10:00–21:00 · 同一时段可预约多位顾客</p></div>
        <button className="primary-button add-button" disabled={readOnly || loadingAppointments || loadedDay !== day || !!loadError} onClick={() => setShowForm(true)}>＋ 预约</button>
      </div>
      <label className="appointment-date-filter">查看日期<input type="date" min="1900-01-01" max="9999-12-31" value={day} onChange={(event) => setDay(event.target.validity.valid ? event.target.value : "")} /></label>
      <div className="appointment-day-navigation">
        <button className="secondary-button" disabled={!day || day <= "1900-01-01"} onClick={() => setDay(shiftAppointmentDay(day, -1))}>前一天</button>
        <button className="secondary-button" onClick={() => setDay(localDateInput())}>今天</button>
        <button className="secondary-button" disabled={!day || day >= "9999-12-31"} onClick={() => setDay(shiftAppointmentDay(day, 1))}>后一天</button>
      </div>
      {readOnly && <div className="notice neutral-notice">连接 Supabase 并应用预约迁移后，可以保存和查看预约记录。</div>}
      {!readOnly && !customers.length && <div className="notice neutral-notice">还没有顾客，可在预约时输入姓名创建非会员档案。</div>}
      {error && <div className="notice error-notice" role="alert">{error}<button onClick={() => setError("")}>知道了</button></div>}
      {!day && <div className="notice neutral-notice">请选择有效的预约日期。</div>}
      {!readOnly && loadError && <div className="notice error-notice" role="alert">读取预约失败：{loadError}<button onClick={() => setLoadRevision((current) => current + 1)}>重试</button></div>}
      {!readOnly && loadingAppointments && <div className="loading-line">正在读取当天预约…</div>}
      {!readOnly && !!day && !loadingAppointments && !loadError && loadedDay === day && (
        <div className="appointment-list">
          {appointments.map((appointment) => {
            const start = new Date(appointment.starts_at);
            const end = new Date(appointment.ends_at);
            const arrivalDifference = appointment.actual_arrived_at
              ? Math.round((Date.parse(appointment.actual_arrived_at) - Date.parse(appointment.starts_at)) / 60000)
              : null;
            const arrivalTiming = appointment.actual_arrived_at
              ? appointmentArrivalTiming(appointment.starts_at, appointment.actual_arrived_at)
              : null;
            const arrivalText = arrivalDifference === null ? null
              : arrivalTiming === "early" ? `提前 ${Math.abs(arrivalDifference)} 分钟`
                : arrivalTiming === "late" ? `迟到 ${arrivalDifference} 分钟` : "准时到店";
            return (
              <article className={`appointment-card ${appointment.status === "cancelled" || appointment.status === "no_show" ? "appointment-closed" : ""}`} key={appointment.id}>
                <div className="appointment-time"><strong>{start.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</strong><span>至 {end.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</span></div>
                <div className="appointment-info">
                  <strong>{appointment.customer_name}</strong>
                  <small>{appointment.services.join("、") || "服务项目未填写"} · {appointmentStatusLabels[appointment.status]}</small>
                  {(appointment.special_request || appointment.note) && <small>{[appointment.special_request, appointment.note].filter(Boolean).join(" · ")}</small>}
                  {arrivalText && <small className="arrival-timing">{arrivalText}</small>}
                </div>
                {!readOnly && !["cancelled", "no_show", "completed"].includes(appointment.status) && (
                  <div className="appointment-actions">
                    {appointment.status === "pending" && <button disabled={updatingAppointmentId !== null} onClick={() => void changeStatus(appointment, "confirmed")}>确认</button>}
                    {!appointment.actual_arrived_at && <button disabled={updatingAppointmentId !== null} onClick={() => void changeStatus(appointment, "arrived")}>记录到店</button>}
                    {appointment.status !== "in_service" && appointment.actual_arrived_at && <button disabled={updatingAppointmentId !== null} onClick={() => void changeStatus(appointment, "in_service")}>开始服务</button>}
                    {appointment.actual_arrived_at && <button disabled={updatingAppointmentId !== null} onClick={() => void changeStatus(appointment, "completed")}>完成</button>}
                    {!appointment.actual_arrived_at && <button disabled={updatingAppointmentId !== null} className="danger-action" onClick={() => void changeStatus(appointment, "cancelled")}>取消</button>}
                    {!appointment.actual_arrived_at && Date.now() >= Date.parse(appointment.starts_at) && <button disabled={updatingAppointmentId !== null} className="danger-action" onClick={() => void changeStatus(appointment, "no_show")}>爽约</button>}
                  </div>
                )}
              </article>
            );
          })}
          {!appointments.length && <EmptyState title="这一天还没有预约" detail="选择其他日期，或添加新的预约。" />}
        </div>
      )}
      {showForm && <AppointmentForm customers={customers} initialCustomerId={initialCustomerId} initialDay={day} onClose={() => { setShowForm(false); onComposerClosed(); }} onSave={saveAppointment} />}
    </section>
  );
}

const appointmentStatusLabels: Record<AppointmentStatus, string> = {
  pending: "待确认",
  confirmed: "已确认",
  arrived: "已到店",
  in_service: "服务中",
  completed: "已完成",
  cancelled: "已取消",
  rescheduled: "已改期",
  no_show: "爽约"
};

function AppointmentForm({ customers, initialCustomerId, initialDay, onClose, onSave }: {
  customers: Customer[];
  initialCustomerId: string | null;
  initialDay: string;
  onClose: () => void;
  onSave: (input: NewGuestAppointment, customerId: string | null, requestId: string) => Promise<void>;
}) {
  const initialCustomer = customers.find((customer) => customer.id === initialCustomerId);
  const [customerId, setCustomerId] = useState(initialCustomer?.id ?? "");
  const [customerSearch, setCustomerSearch] = useState(initialCustomer?.full_name ?? "");
  const [newGuest, setNewGuest] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const [retryOnly, setRetryOnly] = useState(false);
  const [date, setDate] = useState(initialDay);
  const [startTime, setStartTime] = useState("10:00");
  const [duration, setDuration] = useState(60);
  const [servicesText, setServicesText] = useState("");
  const [specialRequest, setSpecialRequest] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const [hour, minute] = startTime.split(":").map(Number);
    const startMinutes = hour * 60 + minute;
    if (!isWithinAppointmentWindow(startMinutes, duration)) {
      setError("预约时间请安排在每天 10:00 到 21:00 之间。");
      return;
    }
    const customer = customers.find((item) => item.id === customerId);
    const name = customer ? customer.full_name : newGuest ? customerSearch.trim() : "";
    if (!name || name.length > 80) {
      setError("请选择顾客，或输入 1–80 个字并选择新建非会员。");
      return;
    }
    const startsAt = new Date(`${date}T${startTime}:00`);
    const endsAt = new Date(startsAt.getTime() + duration * 60000);
    setBusy(true);
    setError("");
    try {
      await onSave({
        customer_name: name,
        starts_at: startsAt.toISOString(),
        ends_at: endsAt.toISOString(),
        services: servicesText.split(/[，,、]/).map((service) => service.trim()).filter(Boolean),
        special_request: specialRequest.trim() || null,
        note: note.trim() || null
      }, customer?.id ?? null, requestId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存预约失败。");
      if (!customer) setRetryOnly(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="新增预约" onClose={() => { if (!busy) onClose(); }}>
      <form className="stack-form" onSubmit={(event) => void submit(event)}>
        {error && <div className="notice error-notice" role="alert">{error}</div>}
        {retryOnly && <div className="notice warning-notice">本次结果尚未确认，请保持内容不变重试；关闭前请先核对日程和非会员档案，避免重复。</div>}
        <fieldset disabled={busy || retryOnly} className="appointment-fields">
        <label>搜索会员或非会员<input value={customerSearch} maxLength={80} onChange={(event) => { setCustomerSearch(event.target.value); setCustomerId(""); setNewGuest(false); }} placeholder="输入姓名、微信名或手机号" /></label>
        {!customerId && !newGuest && customerSearch.trim() && <div className="appointment-candidates">
          {customers.filter((customer) => [customer.full_name, customer.wechat_name, customer.wechat_note, customer.phone]
            .some((value) => value?.toLocaleLowerCase().includes(customerSearch.trim().toLocaleLowerCase()))).map((customer) =>
              <button type="button" key={customer.id} onClick={() => { setCustomerId(customer.id); setCustomerSearch(customer.full_name); }}>
                <strong>{customer.full_name} · {customer.customer_type === "non_member" ? "非会员" : "会员"}</strong><small>{[customer.wechat_name, customer.wechat_note, customer.phone && maskPhone(customer.phone), `档案尾号 ${customer.id.slice(-6)}`].filter(Boolean).join(" · ")}</small>
              </button>)}
          <button type="button" onClick={() => setNewGuest(true)}><strong>新建非会员「{customerSearch.trim()}」</strong><small>将创建独立档案，不会自动合并同名顾客</small></button>
        </div>}
        {(customerId || newGuest) && <p className="security-caption">已选择：{customerSearch}（{newGuest ? "新建非会员" : customers.find((customer) => customer.id === customerId)?.customer_type === "non_member" ? "非会员" : "会员"}）；修改输入可重新选择。</p>}
        <label>预约日期<input type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <div className="appointment-time-inputs">
          <label>开始时间<input type="time" min="10:00" max="20:30" step="900" required value={startTime} onChange={(event) => setStartTime(event.target.value)} /></label>
          <label>预计时长<select value={duration} onChange={(event) => setDuration(Number(event.target.value))}><option value={30}>30 分钟</option><option value={60}>1 小时</option><option value={90}>1.5 小时</option><option value={120}>2 小时</option></select></label>
        </div>
        <label>服务项目<input value={servicesText} onChange={(event) => setServicesText(event.target.value)} placeholder="例如：剪发、染发" /></label>
        <label>顾客需求<textarea rows={2} value={specialRequest} onChange={(event) => setSpecialRequest(event.target.value)} placeholder="选填" /></label>
        <label>备注<textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="选填" /></label>
        </fieldset>
        <p className="security-caption">同一时间可安排多位顾客；预约取消会保留记录。到店时点“记录到店”，用于统计提前或迟到习惯。</p>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={busy}>取消</button><button className="primary-button" disabled={busy}>{busy ? "保存中…" : retryOnly ? "重试核对预约" : "保存预约"}</button></div>
      </form>
    </Modal>
  );
}

function FollowUpMessageDialog({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const [message, setMessage] = useState(() => `${customer.full_name}，你好！最近发型打理得怎么样？有任何问题或需要，欢迎随时联系我。`);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  async function copyMessage() {
    if (busy || !message.trim()) return;
    setStatus("");
    setError("");
    if (!navigator.clipboard?.writeText) {
      setError("当前浏览器不支持自动复制，请长按文字手动复制。");
      return;
    }
    setBusy(true);
    try {
      await navigator.clipboard.writeText(message);
      setStatus("已复制到剪贴板，请自行决定是否发送。");
    } catch {
      setError("复制失败，请检查浏览器权限，或长按文字手动复制。");
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="编辑回访话术" onClose={() => { if (!busy) onClose(); }}>
    <div className="stack-form">
      <label>话术内容<textarea rows={5} value={message} disabled={busy} onChange={(event) => {
        setMessage(event.target.value);
        setStatus("");
        setError("");
      }} /></label>
      <p className="security-caption">文字仅作草稿，关闭后不保存；复制会写入设备剪贴板，不会自动发送或标记回访完成。</p>
      {status && <p className="inline-message" role="status">{status}</p>}
      {error && <div className="notice error-notice" role="alert">{error}</div>}
      <div className="form-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>关闭</button>
        <button type="button" className="primary-button" disabled={busy || !message.trim()} onClick={() => void copyMessage()}>{busy ? "正在复制…" : "复制文字"}</button>
      </div>
    </div>
  </Modal>;
}

function FollowUpDialog({ record, onClose, onCompleted }: {
  record: Pick<ReminderServiceRecord, "id" | "customer_id" | "follow_up_at">;
  onClose: () => void;
  onCompleted: (record: ServiceRecord) => void;
}) {
  const [startedAt] = useState(() => new Date().toISOString());
  const [requestId] = useState(() => crypto.randomUUID());
  const [summary, setSummary] = useState("");
  const [submittedSummary, setSubmittedSummary] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !record.follow_up_at) return;
    const text = submittedSummary ?? (summary.trim() || "无");
    setSubmittedSummary(text);
    setBusy(true);
    setError("");
    try {
      onCompleted(await completeServiceFollowUp(record.customer_id, record.id, record.follow_up_at, startedAt, text, requestId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "回访结果未确认，请核对后重试。");
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="回访总结" onClose={() => { if (!busy) onClose(); }}>
    <form className="stack-form" onSubmit={(event) => void submit(event)}>
      <p>开始时间（本机时间）：{new Date(startedAt).toLocaleString("zh-CN")}</p>
      <label>回访总结<textarea rows={4} maxLength={2000} value={summary} disabled={busy || submittedSummary !== null} onChange={(event) => setSummary(event.target.value)} placeholder="由发型师填写；留空记为“无”" /></label>
      <p className="security-caption">{submittedSummary === null ? "完成后保存开始时间和总结；取消不会保存。" : "已提交的回访状态可能已保存，请核对后再操作。"}本页面不会自动发送消息。</p>
      {error && <div className="notice error-notice" role="alert">{error}</div>}
      {submittedSummary !== null && <p className="settings-note">如结果未确认，请重试核对；关闭后应先重新读取顾客记录。</p>}
      <div className="form-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{submittedSummary === null ? "取消" : "关闭并核对"}</button>
        <button className="primary-button" disabled={busy}>{busy ? "正在保存…" : submittedSummary === null ? "完成回访" : "重试核对"}</button>
      </div>
    </form>
  </Modal>;
}

function CustomerFollowUpHistory({ customerId, readOnly, revision }: { customerId: string; readOnly: boolean; revision: number }) {
  const [records, setRecords] = useState<FollowUpHistory[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setRecords([]);
    setError("");
    if (readOnly) {
      setLoading(false);
      return () => { active = false; };
    }
    setLoading(true);
    void loadCustomerFollowUpHistory(customerId).then((items) => {
      if (active) setRecords(items);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "读取回访历史失败。");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [customerId, readOnly, revision]);

  return <section className="service-history">
    <div className="section-heading"><div><h2>回访历史</h2><p>已完成回访的时间和总结</p></div></div>
    {readOnly && <p className="muted">联网后可查看回访历史。</p>}
    {!readOnly && loading && <div className="loading-line">正在读取回访历史…</div>}
    {!readOnly && error && <div className="notice error-notice" role="alert">回访历史读取失败：{error}</div>}
    {!readOnly && !loading && !error && records.length === 0 && <EmptyState title="暂无已完成的回访" detail="完成回访后，记录会显示在这里。" />}
    {!readOnly && !loading && !error && <div className="service-record-stack">
      {records.map((record) => <article className="service-record-card" key={record.id}>
        <div className="service-record-heading"><div><strong>完成：{new Date(record.completed_at).toLocaleString("zh-CN")}</strong>
          <small>计划回访：{new Date(record.due_at).toLocaleDateString("zh-CN")}</small></div></div>
        <p>开始：{new Date(record.started_at).toLocaleString("zh-CN")}（设备时间）</p>
        <p><b>回访总结：</b>{record.summary || "无"}</p>
      </article>)}
    </div>}
  </section>;
}

function CustomerDetail({ customer, readOnly, onBack, onEdit, onAppointment, onRecharge, onCharge, onServiceSaved }: {
  customer: Customer;
  readOnly: boolean;
  onBack: () => void;
  onEdit: () => void;
  onAppointment: () => void;
  onRecharge: () => void;
  onCharge: () => void;
  onServiceSaved: (record: ServiceRecord) => void;
}) {
  const [serviceRecords, setServiceRecords] = useState<ServiceRecord[]>([]);
  const [serviceLoading, setServiceLoading] = useState(true);
  const [serviceError, setServiceError] = useState("");
  const [serviceReadError, setServiceReadError] = useState("");
  const [serviceRevision, setServiceRevision] = useState(0);
  const [showServiceForm, setShowServiceForm] = useState(false);
  const [followUpToComplete, setFollowUpToComplete] = useState<ServiceRecord | null>(null);
  const [followUpRevision, setFollowUpRevision] = useState(0);
  const [chargeSummary, setChargeSummary] = useState<ReturnType<typeof summarizeMemberCharges> | null>(null);
  const [chargeLoading, setChargeLoading] = useState(true);
  const [chargeError, setChargeError] = useState("");
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [appointmentLoading, setAppointmentLoading] = useState(true);
  const [appointmentError, setAppointmentError] = useState("");
  const [appointmentRevision, setAppointmentRevision] = useState(0);
  const [visibleAppointmentCount, setVisibleAppointmentCount] = useState(8);
  const serviceHistoryRef = useRef<HTMLElement>(null);
  const visitDays = daysSince(customer.last_visit_at);
  const memberCardType = customer.member_card_type ?? memberCardTypeForDiscount(customer.discount_percent);
  const memberCardAmountCents = customer.member_card_amount_cents
    ?? getFixedMemberCardTerms(memberCardType)?.amountCents
    ?? null;
  const isGuest = customer.customer_type === "non_member";
  useEffect(() => {
    let active = true;
    setChargeSummary(null);
    setChargeError("");
    if (readOnly || isGuest) {
      setChargeLoading(false);
      return () => { active = false; };
    }
    setChargeLoading(true);
    void loadCustomerCharges(customer.id).then((charges) => {
      const summary = summarizeMemberCharges(charges);
      if (active) setChargeSummary(summary);
    }).catch((reason: unknown) => {
      if (active) setChargeError(reason instanceof Error ? reason.message : "读取会员扣款统计失败。");
    }).finally(() => {
      if (active) setChargeLoading(false);
    });
    return () => { active = false; };
  }, [customer.id, customer.balance_cents, readOnly, isGuest]);

  useEffect(() => {
    let active = true;
    setServiceRecords([]);
    setServiceReadError("");
    if (readOnly) {
      setServiceLoading(false);
      return () => { active = false; };
    }
    setServiceLoading(true);
    setServiceError("");
    void loadServiceRecords(customer.id).then((records) => {
      if (active) setServiceRecords(records);
    }).catch((reason: unknown) => {
      if (active) setServiceReadError(reason instanceof Error ? reason.message : "读取服务记录失败。");
    }).finally(() => {
      if (active) setServiceLoading(false);
    });
    return () => { active = false; };
  }, [customer.id, readOnly, serviceRevision]);

  useEffect(() => {
    let active = true;
    setAppointments([]);
    setAppointmentError("");
    setVisibleAppointmentCount(8);
    if (readOnly) {
      setAppointmentLoading(false);
      return () => { active = false; };
    }
    setAppointmentLoading(true);
    void loadCustomerAppointments(customer.id).then((items) => {
      if (active) setAppointments(items);
    }).catch((reason: unknown) => {
      if (active) setAppointmentError(reason instanceof Error ? reason.message : "读取顾客预约记录失败。");
    }).finally(() => {
      if (active) setAppointmentLoading(false);
    });
    return () => { active = false; };
  }, [customer.id, readOnly, appointmentRevision]);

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

  const categorySummary = useMemo(() => {
    try {
      return { result: summarizeCustomerServiceCategories(serviceRecords), error: "" };
    } catch (reason) {
      return { result: null, error: reason instanceof Error ? reason.message : "无法统计服务项目金额。" };
    }
  }, [serviceRecords]);
  const visitSummary = useMemo(() => {
    try {
      return { result: summarizeServiceVisits(serviceRecords), error: "" };
    } catch (reason) {
      return { result: null, error: reason instanceof Error ? reason.message : "无法统计到店频率。" };
    }
  }, [serviceRecords]);
  const appointmentCounts = appointments.reduce((counts, appointment) => {
    const weekday = new Date(appointment.starts_at).getDay();
    if (weekday === 0 || weekday === 6) counts.weekend += 1;
    else counts.weekday += 1;
    const hour = new Date(appointment.starts_at).getHours();
    if (hour < 17) counts.daytime += 1;
    else counts.afterWork += 1;
    const period = hour < 12 ? "10–12 点" : hour < 14 ? "12–14 点" : hour < 17 ? "14–17 点" : "17–21 点";
    counts.periods[period] = (counts.periods[period] ?? 0) + 1;
    return counts;
  }, {
    weekday: 0,
    weekend: 0,
    daytime: 0,
    afterWork: 0,
    periods: {} as Record<string, number>
  });
  const commonAppointmentPeriod = Object.entries(appointmentCounts.periods).sort((a, b) => b[1] - a[1])[0]?.[0];
  const arrivalRecords = appointments.filter((appointment): appointment is Appointment & { actual_arrived_at: string } => appointment.actual_arrived_at !== null);
  const earlyArrivals = arrivalRecords.filter((appointment) => appointmentArrivalTiming(appointment.starts_at, appointment.actual_arrived_at) === "early").length;
  const lateArrivals = arrivalRecords.filter((appointment) => appointmentArrivalTiming(appointment.starts_at, appointment.actual_arrived_at) === "late").length;
  const cancelledAppointments = appointments.filter((appointment) => appointment.status === "cancelled").length;
  const noShowAppointments = appointments.filter((appointment) => appointment.status === "no_show").length;

  return (
    <section className="page-section detail-page">
      <button className="back-button" onClick={onBack}>‹　顾客列表</button>
      <div className="profile-header">
        <Initial name={customer.full_name} large />
        <h1>{customer.full_name}</h1>
        <p className="muted">{customer.wechat_name || "微信名称未填写"}{customer.wechat_note ? ` · ${customer.wechat_note}` : ""}</p>
        <div className="tag-row">{isGuest ? <span className="soft-tag">非会员</span> : <span className="soft-tag">{memberDiscountLabel(effectiveMemberDiscount(customer.member_card_type, customer.discount_percent))}会员</span>}{customer.tags?.map((tag) => <span className="soft-tag" key={tag}>{tag}</span>)}</div>
        <button className="secondary-button edit-profile-button" disabled={readOnly} onClick={onEdit}>编辑资料</button>
      </div>

      {!isGuest && <div className="balance-panel">
        <div><span>会员余额</span><strong>{formatMoney(customer.balance_cents)}</strong></div>
        <span className="balance-lock">由服务器核验</span>
      </div>}

      <div className="quick-actions">
        {!isGuest && <button onClick={onCharge} disabled={readOnly} title={readOnly ? "演示模式不可记账" : undefined}><span>−</span>消费</button>}
        {!isGuest && <button onClick={onRecharge} disabled={readOnly} title={readOnly ? "演示模式不可记账" : undefined}><span>＋</span>续费/充值</button>}
        <button onClick={onAppointment} disabled={readOnly} title={readOnly ? "演示模式不可保存预约" : undefined}><span>▦</span>预约</button>
        <button disabled={readOnly} title="查看服务记录中的回访计划" onClick={() => serviceHistoryRef.current?.scrollIntoView({ behavior: "smooth" })}><span>♡</span>回访</button>
      </div>

      <div className="detail-card">
        {!isGuest && <div className="detail-line"><span>会员卡类型</span><strong>{memberCardTypeLabel(memberCardType)}</strong></div>}
        {!isGuest && <div className="detail-line"><span>办卡日期</span><strong>{customer.member_card_opened_date === undefined ? "需更新数据库" : customer.member_card_opened_date || "未填写"}</strong></div>}
        {!isGuest && memberCardAmountCents !== null && <div className="detail-line"><span>办卡金额 · 低余额提醒线</span><strong>{formatMoney(memberCardAmountCents)} · {formatMoney(Math.floor(memberCardAmountCents / 4))}</strong></div>}
        {!isGuest && memberCardType === "haircut_count" && <div className="detail-line"><span>剪发次数</span><strong>{customer.haircut_count_remaining ?? 0} / {customer.haircut_count_total ?? 0} 次</strong></div>}
        <div className="detail-line"><span>最近到店</span><strong>{customer.last_visit_at ? new Date(customer.last_visit_at).toLocaleDateString("zh-CN") : "暂无记录"}{visitDays !== null && <small> · {visitDays} 天前</small>}</strong></div>
        <div className="detail-line"><span>手机号</span><strong>{customer.phone ? maskPhone(customer.phone) : "未填写"}</strong></div>
        <div className="detail-line"><span>顾客偏好</span><strong>{customer.preference || "暂无记录"}</strong></div>
        <div className="detail-line"><span>资料中的回访日期</span><strong>{customer.follow_up_date === undefined ? "需更新数据库" : customer.follow_up_date || "未填写"}</strong></div>
        {customer.follow_up_note && <div className="note-block"><span>回访备注</span><p>{customer.follow_up_note}</p></div>}
        {customer.important_note && <div className="important-note"><b>重点注意</b><p>{customer.important_note}</p></div>}
        {customer.notes && <div className="note-block"><span>备注</span><p>{customer.notes}</p></div>}
      </div>
      <CustomerMediaSection customerId={customer.id} readOnly={readOnly} />
      {!isGuest && <section className="service-history">
        <div className="section-heading"><div><h2>会员卡扣款统计</h2><p>仅统计系统中已记账的会员卡扣款</p></div></div>
        {readOnly && <p className="muted">联网后可查看已记录的会员卡扣款。</p>}
        {!readOnly && chargeLoading && <div className="loading-line">正在读取扣款记录…</div>}
        {chargeError && <div className="notice error-notice" role="alert">{chargeError}</div>}
        {!readOnly && !chargeLoading && !chargeError && chargeSummary && (
          chargeSummary.latest ? <div className="service-summary">
            <div className="service-summary-total"><span>最近一次扣款 · {new Date(chargeSummary.latest.created_at).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}</span><strong>{formatMoney(chargeSummary.latest.amount_cents)}</strong></div>
            <div className="service-category-grid">
              <div><span>本月</span><strong>{formatMoney(chargeSummary.monthCents)}</strong></div>
              <div><span>近 6 个月</span><strong>{formatMoney(chargeSummary.sixMonthsCents)}</strong></div>
              <div><span>近 12 个月</span><strong>{formatMoney(chargeSummary.yearCents)}</strong></div>
            </div>
            <p className="settings-note">仅包含系统已记录的会员卡扣款，不含充值、现金或微信收款；缺失的历史不会自动补算。</p>
          </div> : <EmptyState title="暂无会员卡扣款记录" detail="只有确认记账的会员卡扣款会计入；未记录的历史消费无法统计。" />
        )}
      </section>}
      <section className="service-history" ref={serviceHistoryRef}>
        <div className="section-heading">
          <div><h2>服务记录</h2><p>从开始记录之日起逐步累计</p></div>
          <button className="primary-button add-button" disabled={readOnly || serviceLoading || !!serviceReadError} onClick={() => setShowServiceForm(true)}>＋ 记录本次</button>
        </div>
        {readOnly && <div className="notice neutral-notice">连接并完成数据库更新后，可开始记录服务；演示模式不会保存资料。</div>}
        {serviceError && <div className="notice error-notice" role="alert">{serviceError}<button onClick={() => setServiceError("")}>知道了</button></div>}
        {!readOnly && serviceReadError && <div className="notice error-notice" role="alert">读取服务记录失败：{serviceReadError}<button onClick={() => setServiceRevision((current) => current + 1)}>重试</button></div>}
        {!readOnly && serviceLoading && <div className="loading-line">正在读取服务记录…</div>}
        {!readOnly && !serviceLoading && !serviceReadError && serviceRecords.length > 0 && (
          <div className="service-summary">
            {categorySummary.error && <div className="notice error-notice" role="alert">{categorySummary.error}</div>}
            {categorySummary.result && <>
              <div className="service-summary-total"><span>已记录 {serviceRecords.length} 条 · 截至当前的服务金额</span><strong>{formatMoney(categorySummary.result.total)}</strong></div>
              <ServiceCategoryGrid totals={categorySummary.result} days={categorySummary.result.days} />
              <p className="settings-note">占比按已录入的服务分项金额计算，不等同于实收金额。项目天数只统计填写了对应金额或标准项目名的日期，同日去重；其他写法和未记录的服务不计入。</p>
            </>}
            {visitSummary.error && <div className="notice error-notice" role="alert">{visitSummary.error}</div>}
            {visitSummary.result && <p className="settings-note">
              已记录 {visitSummary.result.visitDays} 个到店日期 · {visitSummary.result.averageIntervalDays === null ? "至少记录两个不同到店日期后可计算频率" : `平均约 ${visitSummary.result.averageIntervalDays} 天到店一次`}
              。同一天多条服务按一次到店计算，不包含未记录的历史。
            </p>}
          </div>
        )}
        {!readOnly && !serviceLoading && !serviceRecords.length && !serviceReadError && (
          <EmptyState title="还没有服务记录" detail="从今天开始记录，每次到店的服务和金额会逐渐形成统计。" />
        )}
        {!readOnly && !serviceLoading && !serviceReadError && <div className="service-record-stack">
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
                {record.follow_up_at && (record.follow_up_completed_at
                  ? <div className="note-block"><span>已回访 · {new Date(record.follow_up_completed_at).toLocaleString("zh-CN")}</span>
                    {record.follow_up_started_at && <p>开始时间：{new Date(record.follow_up_started_at).toLocaleString("zh-CN")}</p>}
                    <p>回访总结：{record.follow_up_summary || "无"}</p></div>
                  : record.follow_up_completed_at === null
                    ? <button className="secondary-button" disabled={readOnly} onClick={() => setFollowUpToComplete(record)}>待回访</button>
                    : <p className="settings-note">需要执行 0008 数据库更新后才能记录回访状态。</p>)}
              </article>
            );
          })}
        </div>}
      </section>
      {followUpToComplete && <FollowUpDialog record={followUpToComplete} onClose={() => setFollowUpToComplete(null)} onCompleted={(updated) => {
        setServiceRecords((current) => current.map((record) => record.id === updated.id ? updated : record));
        setFollowUpRevision((current) => current + 1);
        setFollowUpToComplete(null);
      }} />}
      <CustomerFollowUpHistory customerId={customer.id} readOnly={readOnly} revision={followUpRevision} />
      <section className="member-appointment-history">
        <div className="section-heading"><div><h2>预约习惯</h2><p>含取消、爽约及未来预约；到店统计仅包含已记录到店时间</p></div></div>
        {appointmentError && <div className="notice error-notice" role="alert">读取预约历史失败：{appointmentError}<button onClick={() => setAppointmentRevision((current) => current + 1)}>重试</button></div>}
        {appointmentLoading && <div className="loading-line">正在读取预约记录…</div>}
        {!appointmentLoading && !appointmentError && appointments.length > 0 && <>
          <div className="appointment-habit-summary">
            <span>工作日 <b>{appointmentCounts.weekday}</b></span>
            <span>周末 <b>{appointmentCounts.weekend}</b></span>
            <span>日间 <b>{appointmentCounts.daytime}</b></span>
            <span>下班后 <b>{appointmentCounts.afterWork}</b></span>
            {commonAppointmentPeriod && <span>常预约 <b>{commonAppointmentPeriod}</b></span>}
          </div>
          <div className="appointment-habit-status">
            预约 {appointments.length} 次 · 取消 {cancelledAppointments} 次 · 爽约 {noShowAppointments} 次
            <br />到店记录：提前 {earlyArrivals} 次 · 迟到 {lateArrivals} 次 · 准时 {Math.max(0, arrivalRecords.length - earlyArrivals - lateArrivals)} 次
          </div>
          <div className="member-appointment-list">
            {appointments.slice(0, visibleAppointmentCount).map((appointment) => {
              const difference = appointment.actual_arrived_at
                ? Math.round((Date.parse(appointment.actual_arrived_at) - Date.parse(appointment.starts_at)) / 60000)
                : null;
              const timing = appointment.actual_arrived_at ? appointmentArrivalTiming(appointment.starts_at, appointment.actual_arrived_at) : null;
              const arrivalText = difference === null ? "" : timing === "early" ? `提前 ${Math.abs(difference)} 分钟` : timing === "late" ? `迟到 ${difference} 分钟` : "准时到店";
              return <div className="member-appointment-row" key={appointment.id}>
                <span>{new Date(appointment.starts_at).toLocaleString("zh-CN", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                <strong>{appointmentStatusLabels[appointment.status]}</strong>
                <small>{arrivalText || appointment.services.join("、")}</small>
              </div>;
            })}
          </div>
          {visibleAppointmentCount < appointments.length && <button className="text-button" onClick={() => setVisibleAppointmentCount((current) => current + 8)}>显示更多（剩余 {appointments.length - visibleAppointmentCount} 条）</button>}
          {visibleAppointmentCount > 8 && <button className="text-button" onClick={() => setVisibleAppointmentCount(8)}>收起</button>}
        </>}
        {!appointments.length && !appointmentError && !appointmentLoading && <p className="muted appointment-empty-note">{readOnly ? "连接 Supabase 并应用预约迁移后，可开始累计预约习惯。" : "开始使用预约后，这里会逐步记录顾客的工作日/周末、到店时段、取消、爽约和准时情况。"}</p>}
      </section>
      {showServiceForm && <ServiceRecordForm customer={customer} onClose={() => setShowServiceForm(false)} onSave={saveServiceRecord} />}
    </section>
  );
}

function CustomerMediaSection({ customerId, readOnly }: { customerId: string; readOnly: boolean }) {
  const [items, setItems] = useState<CustomerMedia[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showExisting, setShowExisting] = useState(false);
  const [preview, setPreview] = useState<{ item: CustomerMedia; url: string } | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setItems(await listCustomerMedia(customerId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "读取媒体失败。");
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  async function open(item: CustomerMedia) {
    setError("");
    setPreview(null);
    try {
      setPreview({ item, url: await getCustomerMediaUrl(customerId, item) });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法打开媒体。");
    }
  }

  return <section className="service-history">
    <div className="section-heading"><div><h2>照片</h2><p>图片上传暂未开放</p></div></div>
    <p className="settings-note">暂不上传图片，视频上传已移除。云端已有文件不会删除；媒体备份尚未完成。</p>
    <div className="stack-form media-form">
      <label>选择图片<input type="file" accept="image/*" disabled /></label>
      <button className="primary-button" disabled>图片上传暂未开放</button>
    </div>
    {readOnly ? <p className="muted">联网后可查看已有云端文件。</p> : <>
      <button className="text-button" disabled={loading} onClick={() => { setShowExisting(true); void refresh(); }}>{showExisting ? "刷新已有文件" : "查看已有文件"}</button>
      {error && <div className="notice error-notice" role="alert">{error}</div>}
      {loading && <div className="loading-line">正在读取已有文件…</div>}
      {showExisting && !loading && !error && !items.length && <p className="settings-note">暂无已保存的文件。</p>}
      {items.map((item) => <button className="media-item" key={item.name} onClick={() => void open(item)}>
        {item.name.slice(0, 10)} · {item.kind === "image" ? "照片" : "视频"} · 尾号 {item.name.slice(-6)} <span>查看 ›</span>
      </button>)}
      {preview && <div className="media-preview">
        <p className="settings-note">{preview.item.name.slice(0, 10)} · 私有访问链接有效 5 分钟，过期后请重新查看。</p>
        {preview.item.kind === "image" ? <img src={preview.url} alt="顾客服务照片" /> : <video src={preview.url} controls playsInline />}
        <button className="text-button" onClick={() => setPreview(null)}>关闭预览</button>
      </div>}
    </>}
  </section>;
}

function TextAssistantPage({ text, message, preview, attempted, onText, onParse, onConfirm }: {
  text: string;
  message: string;
  preview: TextChargePreview | null;
  attempted: boolean;
  onText: (value: string) => void;
  onParse: () => void;
  onConfirm: () => void;
}) {
  return (
    <section className="page-section voice-page">
      <p className="eyebrow">TEXT ASSISTANT</p>
      <h1>输入需求，帮你整理</h1>
      <p className="muted">直接打字描述需求。内容会先整理成预览，不会自动保存或扣款。</p>
      <div className="voice-input-wrap">
        <textarea value={text} onChange={(event) => onText(event.target.value)} placeholder="例如：林小满今天烫发 1280 元，六折，会员卡扣款；新增会员小张，6折；查找两个月没来的顾客" rows={5} />
      </div>
      <button className="primary-button wide-button" onClick={onParse} disabled={!text.trim()}>整理文字需求</button>
      <div className="supported-commands">
        <span>支持的文字指令</span><b>新建会员 · 待邀约查询 · 单项目消费预览</b><small>复杂项目、预约和模糊姓名暂不自动处理。</small>
      </div>
      {message && <div className="notice neutral-notice" role="status">{message}</div>}
      {attempted && text.trim() && !preview && <div className="notice neutral-notice">暂时无法安全识别这句话。请补充顾客姓名、项目、原价和折扣，或先手动编辑文字。</div>}
      {preview && (
        <div className="preview-card">
          <div className="preview-heading"><span className="preview-icon">✓</span><div><strong>记账预览</strong><small>请核对后再继续</small></div></div>
          <div className="preview-line"><span>顾客</span><strong>{preview.customerName}</strong></div>
          <div className="preview-line"><span>项目</span><strong>{preview.serviceName}</strong></div>
          <div className="preview-line"><span>原价</span><strong>{formatMoney(preview.originalCents)}</strong></div>
          <div className="preview-line"><span>折扣</span><strong>{preview.discountPercent / 10} 折</strong></div>
          <div className="preview-line total-line"><span>折后金额</span><strong>{formatMoney(preview.amountCents)}</strong></div>
          <div className="notice warning-notice">下一步会打开会员消费确认，显示原价、折扣、折后金额和余额变化；确认后才会扣款。</div>
          <button className="secondary-button wide-button" onClick={onConfirm}>进入消费确认</button>
          <button className="text-button centered" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>返回修改原文</button>
        </div>
      )}
    </section>
  );
}

function BackupSection({ configured, email, userId, onRestored }: { configured: boolean; email: string | null; userId: string | null; onRestored: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [verificationPassword, setVerificationPassword] = useState("");
  const [download, setDownload] = useState<{ url: string; name: string } | null>(null);
  const [summary, setSummary] = useState<BackupSummary | null>(null);
  const [verifiedBackup, setVerifiedBackup] = useState<TextBackup | null>(null);
  const [restoreConfirmation, setRestoreConfirmation] = useState("");
  const [restoreAttempted, setRestoreAttempted] = useState(false);
  const restoreStarted = useRef(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => () => { if (download) URL.revokeObjectURL(download.url); }, [download]);

  async function prepareBackup() {
    setError("");
    setMessage("");
    setDownload(null);
    setSummary(null);
    setVerifiedBackup(null);
    setRestoreConfirmation("");
    if (password.length < 12) { setError("备份密码至少需要 12 个字符。"); return; }
    if (password !== confirmation) { setError("两次输入的备份密码不一致。"); return; }
    setBusy(true);
    try {
      const backup = await exportTextBackup();
      const encrypted = await encryptTextBackup(backup, password);
      setSummary(validateTextBackup(backup).summary);
      setDownload({ url: URL.createObjectURL(new Blob([encrypted], { type: "application/json" })), name: `customer-text-backup-${localDateInput()}.json` });
      setPassword("");
      setConfirmation("");
      setMessage("备份已准备好，请点击下方链接下载并妥善保存。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "准备备份失败。");
    } finally {
      setBusy(false);
    }
  }

  async function verifyBackup() {
    setError("");
    setMessage("");
    setSummary(null);
    setVerifiedBackup(null);
    setRestoreConfirmation("");
    if (!file) { setError("请先选择已下载的备份文件。"); return; }
    setBusy(true);
    try {
      const result = await decryptTextBackup(await file.text(), verificationPassword);
      setSummary(result.summary);
      setVerifiedBackup(result.backup);
      setVerificationPassword("");
      setMessage("文件可解密且基本数据关联已检查；这不代表已完成数据库恢复。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "验证备份失败。");
    } finally {
      setBusy(false);
    }
  }

  async function restoreBackup() {
    if (!verifiedBackup || !userId || restoreConfirmation !== "确认恢复" || restoreStarted.current) return;
    restoreStarted.current = true;
    setError("");
    setMessage("");
    setRestoreAttempted(true);
    setBusy(true);
    try {
      await restoreTextBackup(verifiedBackup, userId);
      setVerifiedBackup(null);
      setRestoreConfirmation("");
      try {
        await onRestored();
        setMessage("服务器已确认恢复，顾客列表已刷新。请核对记录和余额。");
      } catch {
        setMessage("服务器已确认恢复，但本机缓存或列表刷新失败；请勿离线使用，刷新并核对记录，不要重复恢复。");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "恢复结果未确认，请刷新并核对后再操作。");
    } finally {
      setBusy(false);
    }
  }

  return <section className="reminder-settings">
    <h2>文字资料加密备份</h2>
    <p>包含顾客、账本、服务、预约及回访文字记录，不包含照片、视频、本机提醒设置或未确认交易。</p>
    <p>请另存到安全位置并记住密码；密码丢失无法解密。正式使用前仍需完成恢复与云端安全验收。</p>
    <label>设置备份密码<input type="password" autoComplete="new-password" disabled={busy} value={password} onChange={(event) => setPassword(event.target.value)} /></label>
    <label>再次输入备份密码<input type="password" autoComplete="new-password" disabled={busy} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>
    <button className="secondary-button" disabled={!configured || busy} onClick={() => void prepareBackup()}>准备加密备份</button>
    {download && <p><a href={download.url} download={download.name}>下载加密备份文件</a></p>}
    <h3>验证已下载的备份</h3>
    <label>选择备份文件<input type="file" accept=".json,application/json" disabled={busy} onChange={(event) => { setFile(event.target.files?.[0] ?? null); setVerifiedBackup(null); setRestoreConfirmation(""); setSummary(null); setMessage(""); }} /></label>
    <label>备份密码<input type="password" autoComplete="off" disabled={busy} value={verificationPassword} onChange={(event) => { setVerificationPassword(event.target.value); setVerifiedBackup(null); setRestoreConfirmation(""); }} /></label>
    <button className="secondary-button" disabled={busy} onClick={() => void verifyBackup()}>验证文件</button>
    {verifiedBackup && <div>
      <h3>恢复已验证的文字备份</h3>
      <p>目标登录账号：{email || "未登录"}。仅能恢复到没有任何业务数据的账号；不会合并或覆盖。恢复时解密后的资料会发送到当前账号的云数据库。需安装 0010；尚未完成云端及手机验收。</p>
      <label>输入“确认恢复”<input disabled={busy} value={restoreConfirmation} onChange={(event) => setRestoreConfirmation(event.target.value)} /></label>
      <button className="secondary-button" disabled={!configured || !userId || busy || restoreAttempted || restoreConfirmation !== "确认恢复" || Boolean(summary?.inconsistentBalances)} onClick={() => void restoreBackup()}>恢复到当前空账号</button>
      {restoreAttempted && <p>恢复操作已尝试；重新操作前请先刷新并核对当前账号。</p>}
    </div>}
    {error && <div className="notice error-notice" role="alert">{error}</div>}
    {message && <p role="status">{message}</p>}
    {summary && <p>备份时间：{new Date(summary.exportedAt).toLocaleString("zh-CN")}；顾客 {summary.counts.customers} 条，流水 {summary.counts.ledger_transactions} 条，服务 {summary.counts.service_records} 条，预约 {summary.counts.appointments} 条，回访任务 {summary.counts.follow_up_tasks} 条，回访历史 {summary.counts.service_follow_up_history} 条。
      {summary.inconsistentBalances > 0 && <strong> 有 {summary.inconsistentBalances} 位顾客的余额与流水合计不一致，须人工核对。</strong>}</p>}
  </section>;
}

function SettingsPage({ configured, email, userId, reminderRules, onReminderRuleChange, onSignOut, onRestored }: {
  configured: boolean;
  email: string | null;
  userId: string | null;
  reminderRules: ReminderRules;
  onReminderRuleChange: (category: ReminderCategory, value: string) => void;
  onSignOut: () => void;
  onRestored: () => Promise<void>;
}) {
  return (
    <section className="page-section"><p className="eyebrow">PREFERENCES</p><h1>我的</h1>
      <div className="detail-card settings-card">
        <div className="settings-line"><span>数据连接</span><strong>{configured ? "Supabase · 已配置" : "本地演示"}</strong></div>
        <div className="settings-line"><span>账号</span><strong>{email || "未连接账号"}</strong></div>
        <div className="settings-line"><span>备份与恢复</span><strong className="muted">见下方操作</strong></div>
        <div className="settings-line"><span>项目提醒</span><strong className="muted">下方设置天数</strong></div>
      </div>
      <BackupSection configured={configured} email={email} userId={userId} onRestored={onRestored} />
      <div className="reminder-settings">
        <h2>项目邀约提醒</h2>
        <p>超过设置天数未做该项目时，显示在“待邀约”。留空表示暂不提醒。</p>
        {reminderCategories.map(({ key, label }) => (
          <label key={key}>{label}提醒天数
            <input type="number" min="1" max="3650" step="1" inputMode="numeric" value={reminderRules[key]} onChange={(event) => onReminderRuleChange(key, event.target.value)} placeholder="例如 60" />
          </label>
        ))}
        <small>提醒设置目前保存在这台设备的浏览器中。</small>
      </div>
      <div className="install-guide">
        <strong>安装到 iPhone</strong>
        <p>用 Safari 打开应用网址，点“分享”图标，再选“添加到主屏幕”。这是可安装的网页应用，不需要 App Store；当前预览网址可能会变更。</p>
      </div>
      <p className="settings-note">文字助手只处理你输入的内容，不会启用应用内麦克风或自动执行账务操作。正式录入真实资料前，请先确认已配置个人 Supabase 项目，并完成备份恢复和访问隔离验收。</p>
      {configured && <button className="secondary-button wide-button signout-button" onClick={onSignOut}>退出登录</button>}
    </section>
  );
}

function CustomerForm({ initialCustomer, prefill, readOnly, onClose, onSave }: {
  initialCustomer?: Customer;
  prefill?: Partial<Pick<NewCustomer, "full_name" | "discount_percent">>;
  readOnly: boolean;
  onClose: () => void;
  onSave: (input: NewCustomer, openingBalance?: { cents: number; requestId: string }) => Promise<void>;
}) {
  const [name, setName] = useState(initialCustomer?.full_name ?? prefill?.full_name ?? "");
  const [wechat, setWechat] = useState(initialCustomer?.wechat_name ?? "");
  const [wechatNote, setWechatNote] = useState(initialCustomer?.wechat_note ?? "");
  const [phone, setPhone] = useState(initialCustomer?.phone ?? "");
  const initialDiscount = initialCustomer?.discount_percent ?? prefill?.discount_percent ?? null;
  const [memberCardType, setMemberCardType] = useState<MemberCardType>(
    initialCustomer?.member_card_type ?? memberCardTypeForDiscount(initialDiscount)
  );
  const initialCardTerms = getFixedMemberCardTerms(
    initialCustomer?.member_card_type ?? memberCardTypeForDiscount(initialDiscount)
  );
  const [cardAmount, setCardAmount] = useState(() => {
    const cents = initialCustomer?.member_card_amount_cents ?? initialCardTerms?.amountCents;
    return cents ? (cents / 100).toFixed(2) : "";
  });
  const [cardOpenedDate, setCardOpenedDate] = useState(initialCustomer?.member_card_opened_date ?? "");
  const [openingBalance, setOpeningBalance] = useState("");
  const [balanceConfirmed, setBalanceConfirmed] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const attemptedOpening = useRef<string | null>(null);
  const [haircutCountTotal, setHaircutCountTotal] = useState(
    initialCustomer?.haircut_count_total?.toString() ?? ""
  );
  const [haircutCountRemaining, setHaircutCountRemaining] = useState(
    initialCustomer?.haircut_count_remaining?.toString() ?? initialCustomer?.haircut_count_total?.toString() ?? ""
  );
  const [discount, setDiscount] = useState(
    (initialCustomer?.discount_percent ?? prefill?.discount_percent ?? (initialCardTerms?.discountPercent ?? null))?.toString() ?? ""
  );
  const [preference, setPreference] = useState(initialCustomer?.preference ?? "");
  const [notes, setNotes] = useState(initialCustomer?.notes ?? "");
  const [importantNote, setImportantNote] = useState(initialCustomer?.important_note ?? "");
  const [followUpDate, setFollowUpDate] = useState(initialCustomer?.follow_up_date ?? "");
  const [followUpNote, setFollowUpNote] = useState(initialCustomer?.follow_up_note ?? "");
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const selectedCardTerms = getFixedMemberCardTerms(memberCardType);
  const formDiscountPercent = effectiveMemberDiscount(memberCardType, discount.trim() ? Number(discount) : selectedCardTerms?.discountPercent ?? null);
  function changeMemberCardType(type: MemberCardType) {
    setMemberCardType(type);
    const terms = getFixedMemberCardTerms(type);
    setDiscount(String(terms?.discountPercent ?? 100));
    if (terms) setCardAmount((terms.amountCents / 100).toFixed(2));
    else setCardAmount("");
    setHaircutCountTotal("");
    setHaircutCountRemaining("");
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (readOnly) return;
    setBusy(true);
    setFormError("");
    try {
      const isMember = initialCustomer?.customer_type !== "non_member";
      const cardTerms = isMember ? selectedCardTerms : null;
      const amountCents = isMember ? cardTerms?.amountCents ?? parseAmountToCents(cardAmount) : null;
      const totalHaircuts = isMember && memberCardType === "haircut_count" && haircutCountTotal.trim()
        ? Number(haircutCountTotal) : null;
      const remainingHaircuts = isMember && memberCardType === "haircut_count" && haircutCountRemaining.trim()
        ? Number(haircutCountRemaining) : null;
      const openingCents = !initialCustomer && openingBalance.trim() ? parseAmountToCents(openingBalance) : 0;
      if (openingCents === null) throw new Error("请输入正确的转入余额，最多两位小数。");
      if (openingCents > 0 && !balanceConfirmed) throw new Error("请确认填写的是老会员当前剩余余额。");
      if (isMember && (amountCents === null || amountCents <= 0)) throw new Error("请填写有效的办卡金额。");
      if (isMember && memberCardType === "haircut_count"
        && (totalHaircuts === null || remainingHaircuts === null
          || !Number.isInteger(totalHaircuts) || !Number.isInteger(remainingHaircuts)
          || totalHaircuts <= 0 || remainingHaircuts < 0 || remainingHaircuts > totalHaircuts)) {
        throw new Error("请填写有效的剪发总次数和剩余次数。");
      }
      const customerInput: NewCustomer = {
        ...(isMember ? {
          member_card_type: memberCardType,
          member_card_amount_cents: amountCents,
          ...(cardOpenedDate !== (initialCustomer?.member_card_opened_date ?? "")
            ? { member_card_opened_date: cardOpenedDate || null } : {}),
          haircut_count_total: totalHaircuts,
          haircut_count_remaining: remainingHaircuts
        } : {}),
        full_name: name.trim(),
        wechat_name: wechat.trim() || null,
        wechat_note: wechatNote.trim() || null,
        phone: phone.trim() || null,
        discount_percent: !isMember ? initialCustomer?.discount_percent ?? null : formDiscountPercent,
        notes: notes.trim() || null,
        preference: preference.trim() || null,
        important_note: importantNote.trim() || null,
        ...(followUpDate !== (initialCustomer?.follow_up_date ?? "") ? { follow_up_date: followUpDate || null } : {}),
        ...(followUpNote !== (initialCustomer?.follow_up_note ?? "") ? { follow_up_note: followUpNote.trim() || null } : {})
      };
      const attempt = JSON.stringify({ customerInput, openingCents });
      if (attemptedOpening.current && attemptedOpening.current !== attempt) {
        throw new Error("上次保存结果可能尚未确认，请先查看顾客列表核对，避免重复添加。");
      }
      if (openingCents > 0) attemptedOpening.current = attempt;
      await onSave(customerInput, openingCents > 0 ? { cents: openingCents, requestId } : undefined);
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : "保存顾客资料失败。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={initialCustomer ? "编辑顾客资料" : "新增顾客"} onClose={onClose}>
      <form className="stack-form" onSubmit={(event) => void submit(event)}>
        {formError && <div className="notice error-notice" role="alert">{formError}</div>}
        {readOnly && <div className="notice neutral-notice">当前为只读模式，不能保存顾客资料。</div>}
        <label>顾客姓名<input required autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="姓名或常用昵称" /></label>
        <label>微信名称<input value={wechat} onChange={(event) => setWechat(event.target.value)} placeholder="用于搜索和匹配" /></label>
        <label>微信备注<input value={wechatNote} onChange={(event) => setWechatNote(event.target.value)} placeholder="选填" /></label>
        <label>手机号<input type="tel" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="选填" /></label>
        {initialCustomer?.customer_type !== "non_member" && <>
          <label>办卡日期（选填）<input type="date" value={cardOpenedDate} onChange={(event) => setCardOpenedDate(event.target.value)} /></label>
          <p className="security-caption">老会员可填写原来的办卡日期；不确定时可留空，之后再补。</p>
          {!initialCustomer && <>
            <label>老会员当前余额（元）<input type="number" inputMode="decimal" min="0" step="0.01" value={openingBalance} onChange={(event) => { setOpeningBalance(event.target.value); setBalanceConfirmed(false); }} placeholder="没有余额可留空或填 0" /></label>
            <p className="security-caption">从旧系统转入时填写现在剩余的余额，不是办卡金额；这笔钱不会算作今天的充值。</p>
            {openingBalance.trim() !== "" && parseAmountToCents(openingBalance) !== null && (parseAmountToCents(openingBalance) ?? 0) > 0 &&
              <label className="confirm-check"><input type="checkbox" checked={balanceConfirmed} onChange={(event) => setBalanceConfirmed(event.target.checked)} /> 我已核对，这是老会员当前剩余余额</label>}
          </>}
          <label>会员卡类型<select value={memberCardType} onChange={(event) => {
            const type = memberCardTypeOptions.find((option) => option.value === event.target.value)?.value;
            if (type) changeMemberCardType(type);
          }}>
            {memberCardTypeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select></label>
          {selectedCardTerms
            ? <div className="balance-preview">办卡金额 {formatMoney(selectedCardTerms.amountCents)} · {memberDiscountLabel(formDiscountPercent)}</div>
            : <label>办卡金额（元）<input type="number" inputMode="decimal" min="0.01" step="0.01" required value={cardAmount} onChange={(event) => setCardAmount(event.target.value)} placeholder="输入办卡金额" /></label>}
          {memberCardType === "haircut_count" && <>
            <label>剪发总次数<input type="number" inputMode="numeric" min="1" step="1" required value={haircutCountTotal} onChange={(event) => { setHaircutCountTotal(event.target.value); if (!initialCustomer) setHaircutCountRemaining(event.target.value); }} placeholder="例如 10" /></label>
            <label>剩余剪发次数<input type="number" inputMode="numeric" min="0" step="1" required value={haircutCountRemaining} onChange={(event) => setHaircutCountRemaining(event.target.value)} placeholder="新办卡默认等于总次数" /></label>
          </>}
          {memberCardType === "other"
            ? <label>会员折扣（百分比，100 表示原价）<input type="number" min="0" max="100" step="1" value={discount} onChange={(event) => setDiscount(event.target.value)} placeholder="例如 60 表示六折" /></label>
            : !selectedCardTerms && <div className="balance-preview">{formDiscountPercent === 100 ? "按原价扣款，不打折" : `按 ${memberDiscountLabel(formDiscountPercent)} 扣款`}</div>}
          <p className="security-caption">余额低于或等于办卡金额的 25% 时提醒。卡类型和金额只作档案与提醒基准；500 送 500 的赠送余额需另记流水，次卡次数需手动维护。</p>
        </>}
        <label>偏好备注<textarea value={preference} onChange={(event) => setPreference(event.target.value)} rows={2} placeholder="例如：喜欢自然蓬松" /></label>
        <label>普通备注<textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} placeholder="选填" /></label>
        <label>回访日期<input type="date" value={followUpDate} onChange={(event) => setFollowUpDate(event.target.value)} /></label>
        <label>回访备注<textarea value={followUpNote} onChange={(event) => setFollowUpNote(event.target.value)} rows={2} placeholder="选填，例如回访内容或顾客反馈" /></label>
        <p className="security-caption">资料中的回访日期和备注仅作记录，不会自动生成提醒或发送消息；服务记录中的回访计划另行管理。</p>
        <label>重要注意事项<textarea value={importantNote} onChange={(event) => setImportantNote(event.target.value)} rows={2} placeholder="选填" /></label>
        <p className="security-caption">{initialCustomer ? "此处只修改顾客资料，不会更改会员余额或消费流水。" : "转入余额仅用于录入老会员；新充值请在保存后单独记账。"}</p>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose}>取消</button><button className="primary-button" disabled={busy || readOnly}>{busy ? "保存中…" : initialCustomer ? "保存修改" : "保存顾客"}</button></div>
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
        <label>本次服务项目<input value={serviceName} onChange={(event) => setServiceName(event.target.value)} placeholder="例如：剪发、烫发、染发、护理" /></label>
        <p className="settings-note">项目天数只识别“剪发、烫发、染发、护理、其他”标准名称或对应金额；多个项目请用顿号分隔。</p>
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
        <p className="security-caption">金额用于服务记录和后续统计，不会自动扣会员余额；扣卡仍需使用独立消费记账。项目邀约依赖填写对应项目金额；到期回访可在待邀约页面查看，不会主动推送。图片上传暂未开放。</p>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose}>取消</button><button className="primary-button" disabled={busy}>{busy ? "保存中…" : "保存服务记录"}</button></div>
      </form>
    </Modal>
  );
}

function TransactionForm({ kind, customer, readOnly, initialAmountCents, initialDiscountPercent, initialNote, onClose, onSubmit }: {
  kind: LedgerKind;
  customer: Customer;
  readOnly: boolean;
  initialAmountCents?: number | null;
  initialDiscountPercent?: number | null;
  initialNote?: string;
  onClose: () => void;
  onSubmit: (
    amountCents: number,
    paymentMethod: PaymentMethod,
    note: string,
    idempotencyKey: string,
    confirmDuplicate: boolean,
    kind: LedgerKind,
    updateDiscount: boolean,
    discountPercent: number | null,
    originalAmountCents: number | null,
    appliedDiscountPercent: number | null
  ) => Promise<void>;
}) {
  const [operationKind, setOperationKind] = useState(kind);
  const [amount, setAmount] = useState(initialAmountCents ? (initialAmountCents / 100).toFixed(2) : "");
  const [note, setNote] = useState(initialNote ?? "");
  const isOriginalCard = customer.member_card_type === "original_price";
  const [discountChanged, setDiscountChanged] = useState(!isOriginalCard && initialDiscountPercent !== null && initialDiscountPercent !== undefined && initialDiscountPercent !== customer.discount_percent);
  const [discountValue, setDiscountValue] = useState(initialDiscountPercent?.toString() ?? customer.discount_percent?.toString() ?? "");
  const [saveDiscountToProfile, setSaveDiscountToProfile] = useState(false);
  const [pendingTransaction, setPendingTransaction] = useState<PendingTransaction | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(kind === "charge" ? "member_balance" : "wechat");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState(false);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const [pendingLoaded, setPendingLoaded] = useState(false);
  const [pendingError, setPendingError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());
  useEffect(() => {
    let active = true;
    void getPendingLedgerTransaction(customer.id).then((pending) => {
      if (!active) return;
      if (pending) {
        setPendingTransaction(pending);
        setOperationKind(pending.kind);
        setIdempotencyKey(pending.idempotency_key);
        setAmount(((pending.original_amount_cents ?? pending.amount_cents) / 100).toFixed(2));
        setPaymentMethod(pending.payment_method);
        setNote(pending.note);
        setDiscountChanged(Boolean(pending.update_discount) || (
          pending.applied_discount_percent !== null
          && pending.applied_discount_percent !== undefined
          && pending.applied_discount_percent !== customer.discount_percent
        ));
        setDiscountValue((pending.kind === "recharge" ? pending.discount_percent : pending.applied_discount_percent)?.toString() ?? "");
        setSaveDiscountToProfile(Boolean(pending.update_discount));
        setSubmitted(true);
      }
    }).catch((reason: unknown) => {
      if (active) setPendingError(reason instanceof Error ? reason.message : "无法读取待核对交易。");
    }).finally(() => {
      if (active) setPendingLoaded(true);
    });
    return () => { active = false; };
  }, [customer.id]);
  const enteredAmountCents = parseAmountToCents(amount);
  const currentDiscountPercent = effectiveMemberDiscount(customer.member_card_type, customer.discount_percent);
  const selectedDiscountPercent = discountValue.trim() === "" ? 100 : Number(discountValue);
  const appliedDiscountPercent = isOriginalCard ? 100 : discountChanged ? selectedDiscountPercent : currentDiscountPercent;
  const discountValid = Number.isInteger(appliedDiscountPercent) && appliedDiscountPercent >= 0 && appliedDiscountPercent <= 100;
  const originalAmountCents = operationKind === "charge" ? enteredAmountCents : null;
  const calculatedChargeCents = operationKind === "charge" && enteredAmountCents !== null && discountValid
    ? calculateDiscountedCents(enteredAmountCents, appliedDiscountPercent)
    : null;
  const amountCents = submitted && pendingTransaction
    ? pendingTransaction.amount_cents
    : operationKind === "charge"
      ? calculatedChargeCents
      : enteredAmountCents;
  const valid = Number.isSafeInteger(amountCents) && Number(amountCents) > 0
    && (Boolean(pendingTransaction) || (!(operationKind === "charge" || discountChanged) || discountValid));
  const amountValue = amountCents ?? 0;
  const updateDiscount = submitted && pendingTransaction
    ? Boolean(pendingTransaction.update_discount)
    : !isOriginalCard && discountChanged && saveDiscountToProfile;
  const discountToSave = submitted && pendingTransaction
    ? pendingTransaction.discount_percent ?? null
    : updateDiscount
      ? (discountChanged && discountValue.trim() ? Number(discountValue) : discountChanged ? null : customer.discount_percent)
      : null;
  const savedAppliedDiscount = submitted && pendingTransaction
    ? pendingTransaction.applied_discount_percent ?? null
    : operationKind === "charge" ? appliedDiscountPercent : null;
  const nextBalance = operationKind === "charge" ? customer.balance_cents - amountValue : customer.balance_cents + amountValue;
  const sufficient = Boolean(pendingTransaction) || operationKind !== "charge" || amountValue <= customer.balance_cents;
  const discountLabel = savedAppliedDiscount === null || savedAppliedDiscount === 100
    ? "原价"
    : `${(savedAppliedDiscount / 10).toLocaleString("zh-CN")}折`;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (readOnly || !pendingLoaded || pendingError || !valid || !sufficient || (!submitted && !confirmed) || (duplicateWarning && !confirmDuplicate)) return;
    setBusy(true);
    setSubmitError("");
    setSubmitted(true);
    try {
      const requestNote = submitted
        ? pendingTransaction?.note ?? note.trim()
        : [
          note.trim(),
          operationKind === "charge"
            ? `原价 ${formatMoney(Number(originalAmountCents))}，${discountLabel}，折后 ${formatMoney(amountValue)}`
            : "",
          updateDiscount
            ? `会员折扣调整为${discountToSave === null ? "原价" : `${discountToSave / 10}折`}`
            : ""
        ].filter(Boolean).join("；");
      await onSubmit(
        amountValue,
        paymentMethod,
        requestNote,
        idempotencyKey,
        confirmDuplicate,
        operationKind,
        updateDiscount,
        discountToSave,
        submitted ? pendingTransaction?.original_amount_cents ?? null : originalAmountCents,
        savedAppliedDiscount
      );
    } catch (reason) {
      setSubmitError(reason instanceof Error ? reason.message : "交易未能完成，请核对流水。");
      if (reason instanceof Error && /Potential duplicate transaction/i.test(reason.message)) {
        setDuplicateWarning(true);
      }
      try {
        const pending = await getPendingLedgerTransaction(customer.id);
        setPendingTransaction(pending ?? null);
        if (!pending) {
          setSubmitted(false);
          setConfirmed(false);
        }
      } catch (pendingReason) {
        setPendingError(pendingReason instanceof Error ? pendingReason.message : "无法核对待处理交易，请关闭后重试。");
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={operationKind === "charge" ? "会员消费确认" : "会员续费 / 充值"} onClose={onClose}>
      <form className="stack-form" onSubmit={(event) => void submit(event)}>
        {pendingError && <div className="notice error-notice">{pendingError}</div>}
        {submitError && <div className="notice error-notice" role="alert">{submitError}</div>}
        {readOnly && <div className="notice neutral-notice">当前为只读模式，不能进行会员记账。</div>}
        {!pendingLoaded && <div className="notice neutral-notice">正在检查是否有待核对的交易…</div>}
        {submitted && pendingLoaded && !pendingError && <div className="notice warning-notice">发现一笔未确认结果的交易。为避免重复记账，请用相同内容重试完成核对。</div>}
        {duplicateWarning && <label className="confirm-check duplicate-check"><input type="checkbox" checked={confirmDuplicate} onChange={(event) => setConfirmDuplicate(event.target.checked)} />我确认这是另一笔真实交易，继续记账</label>}
        <div className="form-customer"><Initial name={customer.full_name} /><span><b>{customer.full_name}</b><small>当前余额 {formatMoney(customer.balance_cents)} · 当前折扣 {memberDiscountLabel(currentDiscountPercent)}</small></span></div>
        <label>{operationKind === "charge" ? "项目原价（元）" : "续费金额（元）"}<input type="number" inputMode="decimal" step="0.01" min="0.01" required autoFocus disabled={submitted} value={amount} onChange={(event) => { setAmount(event.target.value); setConfirmed(false); }} placeholder="0.00" /></label>
        {operationKind === "charge" && (
          <>
            {!isOriginalCard && <label className="confirm-check"><input type="checkbox" disabled={submitted} checked={discountChanged} onChange={(event) => { setDiscountChanged(event.target.checked); setConfirmed(false); }} />本次消费使用不同折扣</label>}
            {!isOriginalCard && discountChanged && <>
              <label>本次折扣（百分比，60 表示六折）<input type="number" min="0" max="100" step="1" disabled={submitted} value={discountValue} onChange={(event) => { setDiscountValue(event.target.value); setConfirmed(false); }} placeholder="留空表示原价" /></label>
              <label className="confirm-check"><input type="checkbox" disabled={submitted} checked={saveDiscountToProfile} onChange={(event) => { setSaveDiscountToProfile(event.target.checked); setConfirmed(false); }} />将新折扣保存到会员资料</label>
            </>}
            {valid && <div className="price-breakdown">
              <div><span>原价</span><strong>{formatMoney(Number(originalAmountCents))}</strong></div>
              <div><span>本次折扣</span><strong>{discountLabel}</strong></div>
              <div><span>折后消费金额</span><strong>{formatMoney(amountValue)}</strong></div>
            </div>}
          </>
        )}
        {valid && <div className={`balance-preview ${sufficient ? "" : "danger-text"}`}>{pendingTransaction ? "交易结果待核对，余额以服务器返回为准" : <>{operationKind === "charge" ? "消费后余额" : "续费后余额"}　{formatMoney(nextBalance)}{!sufficient && " · 余额不足，请先充值"}</>}</div>}
        {operationKind === "recharge" && <label>收款方式<select disabled={submitted} value={paymentMethod} onChange={(event) => { setPaymentMethod(event.target.value as PaymentMethod); setConfirmed(false); }}><option value="wechat">微信</option><option value="cash">现金</option><option value="other">其他</option></select></label>}
        {operationKind === "recharge" && !isOriginalCard && <div className="discount-update-block">
          <label className="confirm-check"><input type="checkbox" disabled={submitted} checked={discountChanged} onChange={(event) => { setDiscountChanged(event.target.checked); setConfirmed(false); }} />本次续费同时调整会员折扣</label>
          {discountChanged && <>
            <label>续费后折扣（百分比，60 表示六折）<input type="number" min="0" max="100" step="1" disabled={submitted} value={discountValue} onChange={(event) => { setDiscountValue(event.target.value); setConfirmed(false); }} placeholder="留空表示取消折扣" /></label>
            <label className="confirm-check"><input type="checkbox" disabled={submitted} checked={saveDiscountToProfile} onChange={(event) => { setSaveDiscountToProfile(event.target.checked); setConfirmed(false); }} />将折扣变更保存到会员资料</label>
          </>}
        </div>}
        <label>备注（选填）<input disabled={submitted} value={note} onChange={(event) => setNote(event.target.value)} placeholder={operationKind === "charge" ? "消费项目" : "充值说明"} /></label>
        {!submitted && <label className="confirm-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />我已核对{operationKind === "charge" ? "原价、折扣、折后金额和余额变化" : "续费金额、收款方式及折扣变更"}，确认{operationKind === "charge" ? "扣款" : "充值"}</label>}
        <p className="security-caption">确认后由服务器原子记账；如修改折扣，会在同一笔服务器事务中更新会员资料。失败不会显示成功。</p>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose}>关闭</button><button className="primary-button" disabled={readOnly || busy || !pendingLoaded || Boolean(pendingError) || !valid || !sufficient || (!submitted && !confirmed) || (duplicateWarning && !confirmDuplicate)}>{busy ? "等待服务器核验…" : duplicateWarning ? "确认另一笔真实交易" : submitted ? "重试核对同一笔交易" : "确认记账"}</button></div>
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
