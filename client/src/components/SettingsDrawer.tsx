import {
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  CreditCard,
  Database,
  ExternalLink,
  Globe2,
  PauseCircle,
  Pencil,
  Play,
  PlayCircle,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserCheck,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  deleteFirestoreInstruction,
  deleteFirestoreMemoryByContent,
  deleteFirestorePaymentMethod,
  getAuthHeaders,
  saveFirestoreInstruction,
  saveFirestoreMemory,
  saveFirestorePaymentMethod,
  saveFirestorePreferences,
  setDefaultFirestorePaymentMethod,
  setStatusFirestorePaymentMethod,
} from "@/lib/firebase";
import { trpc } from "@/lib/trpc";
import {
  isProModel,
  isUltraModel,
  PRO_DAILY_TOKENS,
  PRO_PRICE_LABEL,
  ULTRA_DAILY_TOKENS,
  ULTRA_PRICE_LABEL,
  type PlanTier,
} from "@shared/accessTier";
import {
  getNextRotatedVoice,
  LEXED_CORE_VOICES,
} from "@shared/voices";
import {
  detectCardBrandFromNumber,
  formatCardBrandLabel,
  formatCardNumberDisplay,
  formatExpiryDisplay,
  isCardExpired,
  MAX_SAVED_PAYMENT_METHODS,
  sanitizeCardSubmissionToSafeMetadata,
  shouldShowPaymentMethodCheck,
  stripNonDigits,
  type SavedPaymentMethodSummary,
} from "@shared/paymentMethods";

export type VoiceOptionItem = {
  id: string;
  name: string;
  group: "Female" | "Male" | "Neutral";
  tone: string;
  description: string;
  languageCode: string;
  provider?: "groq" | "tavus" | "google";
};

export type VoiceToneOption = {
  id: string;
  label: string;
  hint: string;
};

export type ChatSummaryItem = {
  id: string;
  title: string;
  time: string;
  messageCount: number;
};

export type SettingsTabId =
  | "general"
  | "personalization"
  | "connectors"
  | "data"
  | "account";

export type BaseStyleId = "Default" | "Listener" | "Robot" | "Nerd" | "Cynic";

export const BASE_STYLE_OPTIONS: ReadonlyArray<{
  id: BaseStyleId;
  label: string;
  description: string;
}> = [
  { id: "Default", label: "Default", description: "Cheerful and adaptive" },
  { id: "Listener", label: "Listener", description: "Thoughtful and supportive" },
  { id: "Robot", label: "Robot", description: "Efficient and blunt" },
  { id: "Nerd", label: "Nerd", description: "Exploratory and enthusiastic" },
  { id: "Cynic", label: "Cynic", description: "Critical and sarcastic" },
];

const TRAIT_MODIFIERS: ReadonlyArray<{ id: string; label: string; phrase: string }> = [
  { id: "Chatty", label: "Chatty", phrase: "Be conversational and chatty" },
  { id: "Witty", label: "Witty", phrase: "Include subtle wit where natural" },
  { id: "Straight shooting", label: "Straight shooting", phrase: "Be direct and straight shooting" },
  { id: "Encouraging", label: "Encouraging", phrase: "Keep an encouraging, constructive attitude" },
  { id: "Gen Z", label: "Gen Z", phrase: "Use modern, casual phrasing when appropriate" },
];

type SettingsDrawerProps = {
  onClose: () => void;
  initialTab?: SettingsTabId;
  model: string;
  onChangeModel: (model: string) => void;
  thinking: string;
  onChangeThinking: (thinking: string) => void;
  models: ReadonlyArray<{ name: string; note: string; pro?: boolean; ultra?: boolean }>;
  thinkingModes: ReadonlyArray<{ id: string; cost: string }>;
  conversations: ChatSummaryItem[];
  onDeleteConversation: (id: string) => void;
  onPruneConversationsByMonths: (months: 3 | 18 | 36 | null) => void;
  selectedVoice: string;
  onSelectVoice: (voiceId: string) => void;
  selectedTone: string;
  onSelectTone: (toneId: string) => void;
  planTier?: PlanTier;
  hasPro?: boolean;
  hasUltra?: boolean;
  stripeConfigured?: boolean;
  isGuest?: boolean;
  onOpenUpgrade?: (reason?: string) => void;
  onOpenLogin?: () => void;
};

const DEFAULT_TONES: VoiceToneOption[] = [
  { id: "Warm", label: "Warm", hint: "Expressive, empathetic, natural" },
  { id: "Conversational", label: "Conversational", hint: "Relaxed, natural dialogue" },
  { id: "Studio", label: "Studio", hint: "Crisp, clear broadcast delivery" },
  { id: "Calm", label: "Calm", hint: "Soothing, measured pace" },
  { id: "Energetic", label: "Energetic", hint: "Upbeat, lively cadence" },
  { id: "Executive", label: "Executive", hint: "Concise, confident briefing" },
];

export function SettingsDrawer({
  onClose,
  initialTab = "personalization",
  model,
  onChangeModel,
  thinking,
  onChangeThinking,
  models,
  thinkingModes,
  conversations,
  onDeleteConversation,
  onPruneConversationsByMonths,
  selectedVoice,
  onSelectVoice,
  selectedTone,
  onSelectTone,
  planTier = "free",
  hasPro = false,
  hasUltra = false,
  stripeConfigured = false,
  isGuest = false,
  onOpenUpgrade,
  onOpenLogin,
}: SettingsDrawerProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const styleMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const settingsQuery = trpc.lexed.settings.get.useQuery(undefined, { enabled: !isGuest });
  const memoriesQuery = trpc.lexed.memory.list.useQuery(undefined, { enabled: !isGuest });
  const mcpQuery = trpc.lexed.mcp.list.useQuery(undefined, { enabled: !isGuest });
  const recordingsQuery = trpc.lexed.activity.listRecordings.useQuery(undefined, { enabled: !isGuest });
  const publicLinksQuery = trpc.lexed.activity.listPublicLinks.useQuery(undefined, { enabled: !isGuest });
  const paymentMethodsQuery = trpc.lexed.paymentMethods.list.useQuery(undefined, {
    enabled: !isGuest,
  });

  const [customInstructionsDraft, setCustomInstructionsDraft] = useState("");
  const [nicknameDraft, setNicknameDraft] = useState("");
  const [aboutYouDraft, setAboutYouDraft] = useState("");
  const [showSavedRules, setShowSavedRules] = useState(false);

  const [showAddCard, setShowAddCard] = useState(false);
  const [cardHolderDraft, setCardHolderDraft] = useState("");
  const [cardNumberDraft, setCardNumberDraft] = useState("");
  const [cardExpiryDraft, setCardExpiryDraft] = useState("");
  const [cardFormError, setCardFormError] = useState("");
  const [stripeSetupLoading, setStripeSetupLoading] = useState(false);
  const stripeMethodsSyncedRef = useRef(false);

  const updateSettingsMutation = trpc.lexed.settings.update.useMutation({
    onSuccess: (data, variables) => {
      void saveFirestorePreferences(variables);
      void settingsQuery.refetch();
      void mcpQuery.refetch();
      if (data.autoDeleteMonths) {
        onPruneConversationsByMonths(data.autoDeleteMonths);
      }
    },
  });
  const addInstructionMutation = trpc.lexed.settings.addInstruction.useMutation({
    onSuccess: created => {
      void saveFirestoreInstruction({
        id: created.id,
        title: created.title,
        rule: created.rule,
        enabled: created.enabled,
      });
      void settingsQuery.refetch();
      setInstructionTitleDraft("");
      setInstructionRuleDraft("");
      setShowAddInstruction(false);
    },
  });
  const updateInstructionMutation = trpc.lexed.settings.updateInstruction.useMutation({
    onSuccess: updated => {
      void saveFirestoreInstruction({
        id: updated.id,
        title: updated.title,
        rule: updated.rule,
        enabled: updated.enabled,
      });
      void settingsQuery.refetch();
      setEditingRuleId(null);
    },
  });
  const deleteInstructionMutation = trpc.lexed.settings.deleteInstruction.useMutation({
    onSuccess: (_res, variables) => {
      void deleteFirestoreInstruction(variables.id);
      void settingsQuery.refetch();
    },
  });

  const saveMemoryMutation = trpc.lexed.memory.save.useMutation({
    onSuccess: (_res, variables) => {
      void saveFirestoreMemory(variables.content);
      void memoriesQuery.refetch();
      setMemoryDraft("");
    },
  });
  const deleteMemoryMutation = trpc.lexed.memory.delete.useMutation({
    onSuccess: () => void memoriesQuery.refetch(),
  });

  const mcpAddMutation = trpc.lexed.mcp.add.useMutation({
    onSuccess: () => {
      void mcpQuery.refetch();
      setShowMcpAdd(false);
      setMcpError("");
      setMcpDraft({ name: "", endpoint: "", transport: "http", authHeaders: "", enabled: true });
      toast.success("Custom connector saved.");
    },
    onError: error => setMcpError(error.message),
  });
  const mcpToggleMutation = trpc.lexed.mcp.toggle.useMutation({
    onSuccess: () => void mcpQuery.refetch(),
  });
  const mcpRemoveMutation = trpc.lexed.mcp.remove.useMutation({
    onSuccess: () => void mcpQuery.refetch(),
  });
  const mcpRefreshMutation = trpc.lexed.mcp.refresh.useMutation({
    onSuccess: (result, variables) => {
      setMcpError("");
      setMcpToolsMap(prev => ({ ...prev, [variables.id]: result.tools }));
      void mcpQuery.refetch();
      toast.success(`${result.server}: discovered ${result.tools.length} tools`);
    },
    onError: error => setMcpError(error.message),
  });

  const deleteRecordingMutation = trpc.lexed.activity.deleteRecording.useMutation({
    onSuccess: () => void recordingsQuery.refetch(),
  });
  const clearRecordingsMutation = trpc.lexed.activity.clearRecordings.useMutation({
    onSuccess: () => void recordingsQuery.refetch(),
  });
  const deletePublicLinkMutation = trpc.lexed.activity.deletePublicLink.useMutation({
    onSuccess: () => {
      void publicLinksQuery.refetch();
      toast.success("Public link deleted.");
    },
  });

  const addPaymentMethodMutation = trpc.lexed.paymentMethods.add.useMutation();
  const setMainPaymentMethodMutation = trpc.lexed.paymentMethods.setMain.useMutation();
  const setPaymentMethodStatusMutation = trpc.lexed.paymentMethods.setStatus.useMutation();
  const deletePaymentMethodMutation = trpc.lexed.paymentMethods.remove.useMutation();

  const [showAddInstruction, setShowAddInstruction] = useState(false);
  const [instructionTitleDraft, setInstructionTitleDraft] = useState("");
  const [instructionRuleDraft, setInstructionRuleDraft] = useState("");
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [editingRule, setEditingRule] = useState("");
  const [memoryDraft, setMemoryDraft] = useState("");

  const [showMcpAdd, setShowMcpAdd] = useState(false);
  const [mcpError, setMcpError] = useState("");
  const [mcpToolsMap, setMcpToolsMap] = useState<Record<number, Array<{ name: string; description: string }>>>({});
  const [mcpDraft, setMcpDraft] = useState({
    name: "",
    endpoint: "",
    transport: "http" as "http" | "sse",
    authHeaders: "",
    enabled: true,
  });

  const [voices, setVoices] = useState<VoiceOptionItem[]>([]);
  const [tones, setTones] = useState<VoiceToneOption[]>(DEFAULT_TONES);
  const [voicesLoading, setVoicesLoading] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  useEffect(() => {
    const s = settingsQuery.data;
    if (!s) return;
    setCustomInstructionsDraft(s.customInstructionsText ?? "");
    setNicknameDraft(s.nickname ?? "");
    setAboutYouDraft(s.aboutYou ?? "");
  }, [
    settingsQuery.data?.customInstructionsText,
    settingsQuery.data?.nickname,
    settingsQuery.data?.aboutYou,
  ]);

  useEffect(() => {
    if (!styleMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (styleMenuRef.current && !styleMenuRef.current.contains(event.target as Node)) {
        setStyleMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setStyleMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [styleMenuOpen]);

  useEffect(() => {
    let active = true;
    const loadCatalog = async () => {
      setVoicesLoading(true);
      try {
        const res = await fetch("/api/speech/voices", {
          credentials: "include",
          headers: { ...(await getAuthHeaders()) },
        });
        const data = (await res.json().catch(() => null)) as {
          voices?: VoiceOptionItem[];
          tones?: VoiceToneOption[];
          providers?: { groq?: boolean; tavus?: boolean; google?: boolean };
        } | null;
        if (!active || !data) return;
        if (Array.isArray(data.voices) && data.voices.length > 0) setVoices(data.voices);
        if (Array.isArray(data.tones) && data.tones.length > 0) setTones(data.tones);
      } finally {
        if (active) setVoicesLoading(false);
      }
    };
    void loadCatalog();
    return () => {
      active = false;
      previewAudioRef.current?.pause();
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, []);

  useEffect(() => {
    if (
      activeTab !== "account" ||
      isGuest ||
      !stripeConfigured ||
      stripeMethodsSyncedRef.current
    ) {
      return;
    }
    stripeMethodsSyncedRef.current = true;
    void (async () => {
      try {
        const res = await fetch("/api/stripe/payment-methods", {
          credentials: "include",
          headers: { ...(await getAuthHeaders()) },
        });
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as {
          paymentMethods?: SavedPaymentMethodSummary[];
        } | null;
        if (!data?.paymentMethods?.length) return;
        for (const pm of data.paymentMethods) {
          await saveFirestorePaymentMethod({
            id: pm.id,
            brand: pm.brand,
            last4: pm.last4,
            expMonth: pm.expMonth,
            expYear: pm.expYear,
            holderName: pm.holderName,
            source: pm.source,
            stripePaymentMethodId: pm.stripePaymentMethodId,
            status: pm.status,
            setAsMain: pm.isDefault,
          });
        }
        void paymentMethodsQuery.refetch();
      } catch {
        // Non-blocking Stripe sync on Account tab open
      }
    })();
  }, [activeTab, isGuest, stripeConfigured]);

  const settings = settingsQuery.data;
  const enableCustomization = settings?.enableCustomization ?? true;
  const baseStyle = (settings?.baseStyle ?? "Default") as BaseStyleId;
  const instructionsEnabled = settings?.instructionsEnabled ?? true;
  const memoryEnabled = settings?.memoryEnabled ?? true;
  const activityEnabled = settings?.activityEnabled ?? true;
  const autoDeleteMonths = settings?.autoDeleteMonths ?? null;
  const voiceProviderSetting = settings?.voiceProvider ?? "auto";
  const instructions = settings?.instructions ?? [];
  const memories = memoriesQuery.data ?? [];
  const mcpServers = mcpQuery.data?.servers ?? [];
  const mcpActivityDisabled = Boolean(mcpQuery.data?.activityDisabled);
  const recordings = recordingsQuery.data ?? [];
  const publicLinks = publicLinksQuery.data ?? [];
  const savedPaymentMethods = paymentMethodsQuery.data ?? [];

  const detectedCardBrand = detectCardBrandFromNumber(cardNumberDraft);

  const handleSaveManualCard = async (event: React.FormEvent) => {
    event.preventDefault();
    setCardFormError("");
    const sanitized = sanitizeCardSubmissionToSafeMetadata({
      holderName: cardHolderDraft,
      cardNumber: cardNumberDraft,
      expiry: cardExpiryDraft,
    });
    if (!sanitized.ok) {
      setCardFormError(sanitized.error);
      return;
    }

    // Clear raw card number from client memory before async persistence
    setCardNumberDraft("");
    try {
      const saved = await addPaymentMethodMutation.mutateAsync({
        brand: sanitized.data.brand,
        last4: sanitized.data.last4,
        expMonth: sanitized.data.expMonth,
        expYear: sanitized.data.expYear,
        holderName: sanitized.data.holderName,
        source: "manual",
        setAsMain: true,
      });
      await saveFirestorePaymentMethod({
        id: saved.id,
        brand: saved.brand,
        last4: saved.last4,
        expMonth: saved.expMonth,
        expYear: saved.expYear,
        holderName: saved.holderName,
        source: saved.source,
        stripePaymentMethodId: saved.stripePaymentMethodId,
        status: saved.status,
        setAsMain: true,
      });
      await paymentMethodsQuery.refetch();
      setCardHolderDraft("");
      setCardExpiryDraft("");
      setShowAddCard(false);
      toast.success(
        `${formatCardBrandLabel(saved.brand)} •••• ${saved.last4} saved as your main payment method (no charge).`
      );
    } catch (error) {
      setCardFormError(
        error instanceof Error ? error.message : "Could not save payment method."
      );
    }
  };

  const handleStartStripeCardSetup = async () => {
    setStripeSetupLoading(true);
    setCardFormError("");
    try {
      const res = await fetch("/api/stripe/setup-session", {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          ...(await getAuthHeaders()),
        },
      });
      const data = (await res.json().catch(() => null)) as {
        url?: string;
        message?: string;
      } | null;
      if (!res.ok || !data?.url) {
        throw new Error(data?.message || "Could not launch Stripe card setup.");
      }
      if (window.top && window.top !== window.self) {
        try {
          window.top.location.href = data.url;
          return;
        } catch {
          window.location.href = data.url;
          return;
        }
      }
      window.location.href = data.url;
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not launch Stripe card setup."
      );
      setStripeSetupLoading(false);
    }
  };

  type CardActionTarget = Pick<
    SavedPaymentMethodSummary,
    "id" | "brand" | "last4" | "status" | "isDefault"
  >;

  const handleSetMainCard = async (card: CardActionTarget) => {
    try {
      await setMainPaymentMethodMutation.mutateAsync({ id: card.id });
      await setDefaultFirestorePaymentMethod(card.id);
      await paymentMethodsQuery.refetch();
      toast.success(
        `${formatCardBrandLabel(card.brand)} •••• ${card.last4} is now your main payment method.`
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not update main payment method."
      );
    }
  };

  const handleToggleCardStatus = async (card: CardActionTarget) => {
    const nextStatus = card.status === "active" ? "inactive" : "active";
    try {
      await setPaymentMethodStatusMutation.mutateAsync({
        id: card.id,
        status: nextStatus,
      });
      await setStatusFirestorePaymentMethod(card.id, nextStatus);
      await paymentMethodsQuery.refetch();
      toast.success(
        nextStatus === "active"
          ? `${formatCardBrandLabel(card.brand)} •••• ${card.last4} marked active.`
          : `${formatCardBrandLabel(card.brand)} •••• ${card.last4} paused.`
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not update card status."
      );
    }
  };

  const handleDeleteCard = async (card: CardActionTarget) => {
    try {
      await deletePaymentMethodMutation.mutateAsync({ id: card.id });
      await deleteFirestorePaymentMethod(card.id);
      await paymentMethodsQuery.refetch();
      toast.success(
        `Removed ${formatCardBrandLabel(card.brand)} •••• ${card.last4}.`
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not remove payment method."
      );
    }
  };

  const minimizedVoices = useMemo(() => {
    return LEXED_CORE_VOICES.map(v => ({
      id: v.id,
      label: v.name,
      toneLabel: v.tone,
      toneStyle: v.toneStyle,
      provider: v.provider,
    }));
  }, []);

  const activeStyleOption =
    BASE_STYLE_OPTIONS.find(opt => opt.id === baseStyle) ?? BASE_STYLE_OPTIONS[0];

  const handleTraitToggle = (phrase: string) => {
    const current = customInstructionsDraft.trim();
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?:^|\\n|,\\s*)${escaped}\\.?`, "i");
    let next: string;
    if (regex.test(current)) {
      next = current
        .replace(regex, "")
        .replace(/^\s*[,.\n]+|[,.\n]+\s*$/g, "")
        .trim();
    } else {
      next = current ? `${current}\n${phrase}.` : `${phrase}.`;
    }
    setCustomInstructionsDraft(next);
    updateSettingsMutation.mutate({ customInstructionsText: next });
  };

  const isTraitActive = (phrase: string) =>
    customInstructionsDraft.toLowerCase().includes(phrase.toLowerCase());

  const handleVoiceChange = (voiceId: string) => {
    onSelectVoice(voiceId);
    const chosen = voices.find(v => v.id === voiceId);
    const nextProvider = chosen?.provider ?? voiceProviderSetting;
    updateSettingsMutation.mutate({
      voiceId,
      voiceProvider:
        nextProvider === "groq" || nextProvider === "tavus" || nextProvider === "google"
          ? nextProvider
          : "auto",
    });
  };

  const handleToneChange = (toneId: string) => {
    onSelectTone(toneId);
    updateSettingsMutation.mutate({ voiceTone: toneId });
  };

  const handlePreviewVoice = async () => {
    if (previewPlaying) {
      previewAudioRef.current?.pause();
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      setPreviewPlaying(false);
      return;
    }
    setPreviewPlaying(true);

    const sampleText = `Hello! This is Lexed speaking in a ${selectedTone.toLowerCase()} voice style.`;
    const chosen = voices.find(v => v.id === selectedVoice);

    const playBrowserFallback = async (): Promise<boolean> => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
      window.speechSynthesis.cancel();
      let sysVoices = window.speechSynthesis.getVoices();
      if (sysVoices.length === 0) {
        await new Promise<void>(resolve => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            window.speechSynthesis.removeEventListener?.("voiceschanged", finish);
            resolve();
          };
          window.speechSynthesis.addEventListener?.("voiceschanged", finish);
          window.setTimeout(finish, 250);
        });
        sysVoices = window.speechSynthesis.getVoices();
      }
      const utterance = new SpeechSynthesisUtterance(sampleText);
      const preferred =
        sysVoices.find(v => chosen && v.name.toLowerCase().includes(chosen.name.toLowerCase())) ??
        sysVoices.find(v =>
          chosen?.group === "Female"
            ? /female|samantha|victoria|zira|karen|aria/i.test(v.name)
            : /male|daniel|david|alex|george/i.test(v.name)
        ) ??
        sysVoices.find(v => v.lang.startsWith("en"));
      if (preferred) utterance.voice = preferred;
      utterance.rate = selectedTone === "Energetic" ? 1.08 : selectedTone === "Calm" ? 0.94 : 1.01;
      utterance.pitch = chosen?.group === "Female" ? 1.05 : 0.96;
      utterance.onend = () => setPreviewPlaying(false);
      utterance.onerror = () => setPreviewPlaying(false);
      window.speechSynthesis.speak(utterance);
      return true;
    };

    try {
      const res = await fetch("/api/speech/synthesize", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify({
          text: sampleText,
          voice: selectedVoice,
          tone: selectedTone,
          provider: chosen?.provider ?? voiceProviderSetting,
          title: `Voice preview (${selectedTone})`,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(err?.message || "Voice preview is unavailable right now.");
      }
      const blob = await res.blob();
      if (blob.size < 64) {
        throw new Error("Voice audio stream returned empty.");
      }
      const url = URL.createObjectURL(blob);
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = url;
      const audio = new Audio(url);
      previewAudioRef.current = audio;
      audio.onended = () => {
        setPreviewPlaying(false);
        void recordingsQuery.refetch();
      };
      audio.onerror = () => {
        void playBrowserFallback().then(started => {
          if (!started) setPreviewPlaying(false);
        });
      };
      await audio.play();
    } catch (error) {
      const startedFallback = await playBrowserFallback().catch(() => false);
      if (!startedFallback) {
        setPreviewPlaying(false);
        toast.error(error instanceof Error ? error.message : "Could not preview voice.");
      } else {
        toast.info("Playing local voice preview while cloud voice reconnects.");
      }
    }
  };

  const formatTimestamp = (ts: number | string) =>
    new Date(ts).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });

  const NAV_ITEMS: ReadonlyArray<{
    id: SettingsTabId;
    label: string;
    icon: typeof Settings;
  }> = [
    { id: "general", label: "General", icon: Settings },
    { id: "personalization", label: "Personalization", icon: Sparkles },
    { id: "connectors", label: "Apps & Connectors", icon: Globe2 },
    { id: "data", label: "Data controls", icon: Database },
    { id: "account", label: "Account", icon: UserCheck },
  ];

  if (isGuest) {
    return (
      <div className="settings-shell">
        <aside className="settings-nav" aria-label="Settings sections">
          <div className="settings-nav-top">
            <button
              type="button"
              className="settings-close-btn"
              onClick={onClose}
              aria-label="Close settings"
            >
              <X size={18} />
            </button>
          </div>
        </aside>
        <div className="settings-main">
          <div className="settings-panel-body">
            <h3 className="settings-panel-title">Sign in required for Settings</h3>
            <p className="lexed-pro-sub">
              Guest mode is limited to basic chat tries. Sign in with Google or email to unlock Settings, Voiceover, Saved Memory, Custom Skills, and Saved Cards.
            </p>
            <div className="settings-done-row">
              <button
                type="button"
                className="lexed-pro-cta lexed-reflective-cta"
                onClick={() => {
                  onClose();
                  onOpenLogin?.();
                }}
              >
                <span>Sign in to unlock Settings</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="settings-shell">
      <aside className="settings-nav" aria-label="Settings sections">
        <div className="settings-nav-top">
          <button
            type="button"
            className="settings-close-btn"
            onClick={onClose}
            aria-label="Close settings"
          >
            <X size={18} />
          </button>
        </div>
        <nav className="settings-nav-list" role="tablist" aria-orientation="vertical">
          {NAV_ITEMS.map(item => {
            const Icon = item.icon;
            const selected = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`settings-nav-item ${selected ? "active" : ""}`}
                onClick={() => setActiveTab(item.id)}
              >
                <Icon size={16} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      <div className="settings-main" role="tabpanel" aria-label={`${activeTab} settings`}>
        {activeTab === "personalization" && (
          <div className="settings-panel-body">
            <h3 className="settings-panel-title">Personalization</h3>

            {/* Enable customization */}
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>Enable customization</strong>
                <p>Customize how Lexed responds across chats and Live sessions.</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={enableCustomization}
                aria-label="Enable customization"
                className={`lexed-switch settings-blue-switch ${enableCustomization ? "on" : ""}`}
                onClick={() =>
                  updateSettingsMutation.mutate({
                    enableCustomization: !enableCustomization,
                    instructionsEnabled: !enableCustomization,
                  })
                }
              >
                <span className="lexed-switch-thumb" />
              </button>
            </div>

            {/* Base style and tone */}
            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>Base style and tone</strong>
                <p>Set the style and tone Lexed uses when responding.</p>
              </div>
              <div className="settings-style-picker" ref={styleMenuRef}>
                <button
                  type="button"
                  className="settings-style-trigger"
                  aria-haspopup="listbox"
                  aria-expanded={styleMenuOpen}
                  aria-label="Base style and tone"
                  onClick={() => setStyleMenuOpen(v => !v)}
                >
                  <span>{activeStyleOption.label}</span>
                  <ChevronDown size={14} className={styleMenuOpen ? "rotate" : ""} />
                </button>
                {styleMenuOpen && (
                  <div
                    className="settings-style-menu"
                    role="listbox"
                    aria-label="Choose base style and tone"
                  >
                    {BASE_STYLE_OPTIONS.map(option => {
                      const isSelected = option.id === baseStyle;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`settings-style-option ${isSelected ? "selected" : ""}`}
                          onClick={() => {
                            updateSettingsMutation.mutate({ baseStyle: option.id });
                            setStyleMenuOpen(false);
                          }}
                        >
                          <div className="settings-style-option-copy">
                            <strong>{option.label}</strong>
                            <span>{option.description}</span>
                          </div>
                          {isSelected && <Check size={15} className="settings-style-check" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Custom instructions */}
            <div className="settings-block">
              <div className="settings-block-head">
                <strong>Custom instructions</strong>
                {customInstructionsDraft !== (settings?.customInstructionsText ?? "") && (
                  <button
                    type="button"
                    className="tiny-action"
                    onClick={() =>
                      updateSettingsMutation.mutate({
                        customInstructionsText: customInstructionsDraft,
                      })
                    }
                  >
                    Save
                  </button>
                )}
              </div>
              <textarea
                className="settings-textarea"
                value={customInstructionsDraft}
                onChange={e => setCustomInstructionsDraft(e.target.value)}
                onBlur={() => {
                  if (customInstructionsDraft !== (settings?.customInstructionsText ?? "")) {
                    updateSettingsMutation.mutate({
                      customInstructionsText: customInstructionsDraft,
                    });
                  }
                }}
                placeholder="Additional behavior, style, and tone preferences"
                aria-label="Custom instructions"
                rows={3}
                maxLength={2400}
              />
              <div className="settings-trait-chips" role="group" aria-label="Quick personality traits">
                {TRAIT_MODIFIERS.map(trait => {
                  const active = isTraitActive(trait.phrase);
                  return (
                    <button
                      key={trait.id}
                      type="button"
                      aria-pressed={active}
                      className={`settings-trait-chip ${active ? "active" : ""}`}
                      onClick={() => handleTraitToggle(trait.phrase)}
                    >
                      {trait.label}
                    </button>
                  );
                })}
              </div>

              <div className="settings-rules-subbar">
                <button
                  type="button"
                  className="settings-text-link"
                  onClick={() => setShowSavedRules(v => !v)}
                >
                  <SlidersHorizontal size={12} />
                  <span>
                    {showSavedRules ? "Hide" : "Manage"} individual rules ({instructions.length})
                  </span>
                </button>
                <button
                  type="button"
                  className="tiny-action"
                  onClick={() => {
                    setShowSavedRules(true);
                    setShowAddInstruction(v => !v);
                  }}
                >
                  <Plus size={12} /> {showAddInstruction ? "Close" : "Add rule"}
                </button>
              </div>

              {(showSavedRules || showAddInstruction) && (
                <div className="settings-rules-drawer">
                  <div className="lexed-settings-row-head">
                    <div className="lexed-settings-copy">
                      <strong>Named formatting rules</strong>
                      <p>Toggle individual instruction cards applied alongside your main customization.</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={instructionsEnabled}
                      aria-label="Toggle named instruction rules"
                      className={`lexed-switch compact ${instructionsEnabled ? "on" : ""}`}
                      onClick={() =>
                        updateSettingsMutation.mutate({ instructionsEnabled: !instructionsEnabled })
                      }
                    >
                      <span className="lexed-switch-thumb" />
                    </button>
                  </div>

                  {showAddInstruction && (
                    <form
                      className="vault-form"
                      onSubmit={event => {
                        event.preventDefault();
                        if (!instructionTitleDraft.trim() || instructionRuleDraft.trim().length < 2) return;
                        addInstructionMutation.mutate({
                          title: instructionTitleDraft.trim(),
                          rule: instructionRuleDraft.trim(),
                          enabled: true,
                        });
                      }}
                    >
                      <input
                        value={instructionTitleDraft}
                        onChange={e => setInstructionTitleDraft(e.target.value)}
                        placeholder="Rule label (e.g., Response format)"
                        maxLength={80}
                        required
                      />
                      <textarea
                        value={instructionRuleDraft}
                        onChange={e => setInstructionRuleDraft(e.target.value)}
                        placeholder="Tell Lexed how to format code, slides, or answers…"
                        rows={2}
                        maxLength={1200}
                        required
                      />
                      <button
                        type="submit"
                        className="toolbar-button full"
                        disabled={addInstructionMutation.isPending}
                      >
                        {addInstructionMutation.isPending ? "Saving rule…" : "Save rule"}
                      </button>
                    </form>
                  )}

                  <div className="lexed-list-stack">
                    {instructions.length === 0 ? (
                      <div className="lexed-empty-line">No named rules yet.</div>
                    ) : (
                      instructions.map(rule => (
                        <div key={rule.id} className="lexed-list-item">
                          {editingRuleId === rule.id ? (
                            <form
                              className="vault-form lexed-inline-edit"
                              onSubmit={event => {
                                event.preventDefault();
                                updateInstructionMutation.mutate({
                                  id: rule.id,
                                  title: editingTitle.trim(),
                                  rule: editingRule.trim(),
                                });
                              }}
                            >
                              <input
                                value={editingTitle}
                                onChange={e => setEditingTitle(e.target.value)}
                                aria-label="Edit rule title"
                                maxLength={80}
                                required
                              />
                              <textarea
                                value={editingRule}
                                onChange={e => setEditingRule(e.target.value)}
                                aria-label="Edit rule text"
                                rows={2}
                                maxLength={1200}
                                required
                              />
                              <div className="lexed-inline-actions">
                                <button type="submit" className="tiny-action">
                                  <Check size={12} /> Save
                                </button>
                                <button
                                  type="button"
                                  className="tiny-action"
                                  onClick={() => setEditingRuleId(null)}
                                >
                                  Cancel
                                </button>
                              </div>
                            </form>
                          ) : (
                            <>
                              <div className="lexed-item-main">
                                <div className="lexed-item-title-row">
                                  <strong>{rule.title}</strong>
                                  <span className="lexed-status-text">
                                    {rule.enabled ? "Active" : "Paused"}
                                  </span>
                                </div>
                                <p>{rule.rule}</p>
                              </div>
                              <div className="lexed-item-controls">
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={rule.enabled}
                                  aria-label={`Toggle rule ${rule.title}`}
                                  className={`lexed-switch compact ${rule.enabled ? "on" : ""}`}
                                  onClick={() =>
                                    updateInstructionMutation.mutate({
                                      id: rule.id,
                                      enabled: !rule.enabled,
                                    })
                                  }
                                >
                                  <span className="lexed-switch-thumb" />
                                </button>
                                <button
                                  type="button"
                                  className="lexed-icon-btn"
                                  aria-label={`Edit rule ${rule.title}`}
                                  onClick={() => {
                                    setEditingRuleId(rule.id);
                                    setEditingTitle(rule.title);
                                    setEditingRule(rule.rule);
                                  }}
                                >
                                  <Pencil size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="lexed-icon-btn danger"
                                  aria-label={`Delete rule ${rule.title}`}
                                  onClick={() => deleteInstructionMutation.mutate({ id: rule.id })}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="settings-section-divider" />

            {/* About you */}
            <h4 className="settings-subheading">About you</h4>

            <div className="settings-block">
              <label className="settings-field-label" htmlFor="settings-nickname-input">
                Nickname
              </label>
              <input
                id="settings-nickname-input"
                className="settings-input"
                value={nicknameDraft}
                onChange={e => setNicknameDraft(e.target.value)}
                onBlur={() => {
                  if (nicknameDraft !== (settings?.nickname ?? "")) {
                    updateSettingsMutation.mutate({ nickname: nicknameDraft.trim() });
                  }
                }}
                placeholder="What should Lexed call you?"
                maxLength={80}
              />
            </div>

            <div className="settings-block">
              <label className="settings-field-label" htmlFor="settings-about-input">
                More about you
              </label>
              <textarea
                id="settings-about-input"
                className="settings-textarea"
                value={aboutYouDraft}
                onChange={e => setAboutYouDraft(e.target.value)}
                onBlur={() => {
                  if (aboutYouDraft !== (settings?.aboutYou ?? "")) {
                    updateSettingsMutation.mutate({ aboutYou: aboutYouDraft.trim() });
                  }
                }}
                placeholder="Role, projects, preferred languages, or anything helpful to remember"
                rows={2}
                maxLength={1200}
              />
            </div>

            {/* Memory */}
            <div className="settings-block">
              <div className="settings-row compact">
                <div className="settings-row-copy">
                  <strong>Memory</strong>
                  <p>Allow Lexed and Live Chat to save and recall key details across conversations.</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={memoryEnabled}
                  aria-label="Toggle automatic chat memory"
                  className={`lexed-switch settings-blue-switch ${memoryEnabled ? "on" : ""}`}
                  onClick={() => updateSettingsMutation.mutate({ memoryEnabled: !memoryEnabled })}
                >
                  <span className="lexed-switch-thumb" />
                </button>
              </div>

              <form
                className="lexed-inline-add"
                onSubmit={event => {
                  event.preventDefault();
                  if (memoryDraft.trim().length < 2) return;
                  saveMemoryMutation.mutate({ content: memoryDraft.trim() });
                }}
              >
                <input
                  value={memoryDraft}
                  onChange={e => setMemoryDraft(e.target.value)}
                  placeholder="Add a saved memory manually…"
                  aria-label="Add a saved memory"
                  maxLength={500}
                />
                <button
                  type="submit"
                  className="tiny-action"
                  disabled={saveMemoryMutation.isPending || memoryDraft.trim().length < 2}
                >
                  <Plus size={12} /> Save
                </button>
              </form>

              <div className="lexed-list-stack">
                {memories.length === 0 ? (
                  <div className="lexed-empty-line">No saved memories yet.</div>
                ) : (
                  memories.map(memory => (
                    <div key={memory.id} className="lexed-list-item compact">
                      <div className="lexed-item-main">
                        <p>{memory.content}</p>
                      </div>
                      <button
                        type="button"
                        className="lexed-icon-btn danger"
                        aria-label={`Delete memory ${memory.content.slice(0, 28)}`}
                        onClick={() => {
                          void deleteFirestoreMemoryByContent(memory.content);
                          deleteMemoryMutation.mutate({ id: memory.id });
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === "general" && (
          <div className="settings-panel-body">
            <h3 className="settings-panel-title">General</h3>

            <div className="lexed-voice-glass-bar" role="region" aria-label="Voice options bar">
              <div className="lexed-voice-bar-head">
                <span className="lexed-voice-bar-title">
                  Voice · {minimizedVoices.find(v => v.id.toLowerCase() === selectedVoice.toLowerCase())?.toneLabel ?? "Warm · Studio"}
                </span>
                <div className="lexed-voice-bar-actions">
                  <button
                    type="button"
                    className="tiny-action"
                    onClick={() => {
                      const next = getNextRotatedVoice(selectedVoice);
                      handleVoiceChange(next.id);
                      handleToneChange(next.toneStyle);
                    }}
                    title="Rotate through Atlas, Clara (British), Marcus (Deep), and Leo (Energetic)"
                  >
                    <RefreshCw size={12} /> Rotate tone
                  </button>
                  <select
                    className="lexed-voice-tone-mini"
                    value={selectedTone}
                    onChange={e => handleToneChange(e.target.value)}
                    aria-label="Voice delivery tone"
                  >
                    {tones.map(tone => (
                      <option key={tone.id} value={tone.id}>
                        {tone.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className={`lexed-voice-preview-mini ${previewPlaying ? "playing" : ""}`}
                    onClick={() => void handlePreviewVoice()}
                    aria-label={previewPlaying ? "Stop voice preview" : "Preview selected voice"}
                    title={previewPlaying ? "Stop preview" : "Preview voice"}
                  >
                    {previewPlaying ? <Volume2 size={13} /> : <Play size={13} />}
                  </button>
                </div>
              </div>

              <div className="lexed-voice-bar-pills" role="radiogroup" aria-label="Lexed voice style">
                {voicesLoading && !minimizedVoices.length ? (
                  <span className="lexed-voice-bar-loading">Loading…</span>
                ) : (
                  minimizedVoices.map(voice => {
                    const active = selectedVoice.toLowerCase() === voice.id.toLowerCase();
                    return (
                      <button
                        key={voice.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`lexed-voice-bar-pill ${active ? "active" : ""}`}
                        onClick={() => {
                          handleVoiceChange(voice.id);
                          handleToneChange(voice.toneStyle);
                        }}
                      >
                        <span>{voice.label}</span>
                        <small className="lexed-voice-pill-tone">{voice.toneLabel}</small>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="lexed-dual-fields">
              <label className="utility-field">
                <span>Default Model</span>
                <select
                  value={model}
                  onChange={e => {
                    const nextModel = e.target.value;
                    if (isUltraModel(nextModel) && !hasUltra) {
                      onOpenUpgrade?.(`${nextModel} is an Ultra model`);
                      return;
                    }
                    if (isProModel(nextModel) && !hasPro) {
                      onOpenUpgrade?.(`${nextModel} is a Pro model`);
                      return;
                    }
                    onChangeModel(nextModel);
                  }}
                  aria-label="Default model"
                >
                  {models.map(item => (
                    <option key={item.name} value={item.name}>
                      {item.ultra ? `${item.name} · Ultra` : item.pro ? `${item.name} · Pro` : item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="utility-field">
                <span>Thinking Depth</span>
                <select
                  value={thinking}
                  onChange={e => onChangeThinking(e.target.value)}
                  aria-label="Default thinking mode"
                >
                  {thinkingModes.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.id} · {item.cost}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        )}

        {activeTab === "connectors" && (
          <div className="settings-panel-body">
            <h3 className="settings-panel-title">Apps &amp; Connectors</h3>

            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>Custom Connectors (Web/MCP)</strong>
                <p>
                  Link custom workspaces and apps using Model Context Protocol (MCP) servers. Live execution runs inside Lexed Code.
                </p>
              </div>
              <button
                type="button"
                className="tiny-action"
                onClick={() => {
                  setMcpError("");
                  setShowMcpAdd(v => !v);
                }}
              >
                <Plus size={12} /> {showMcpAdd ? "Cancel" : "Add MCP"}
              </button>
            </div>

            {mcpActivityDisabled && (
              <div className="lexed-warning-note">
                Apps Activity is turned off in Data controls, so Connected Apps &amp; MCP execution are paused.
              </div>
            )}

            {showMcpAdd && (
              <form
                className="vault-form"
                onSubmit={event => {
                  event.preventDefault();
                  setMcpError("");
                  mcpAddMutation.mutate(mcpDraft);
                }}
              >
                <input
                  value={mcpDraft.name}
                  onChange={e => setMcpDraft(v => ({ ...v, name: e.target.value }))}
                  placeholder="Connector name (e.g., Custom Workspace MCP)"
                  maxLength={120}
                  required
                />
                <input
                  value={mcpDraft.endpoint}
                  onChange={e => setMcpDraft(v => ({ ...v, endpoint: e.target.value }))}
                  placeholder="https://mcp.example.com/mcp"
                  type="url"
                  maxLength={512}
                  required
                />
                <select
                  value={mcpDraft.transport}
                  onChange={e => setMcpDraft(v => ({ ...v, transport: e.target.value as "http" | "sse" }))}
                  aria-label="MCP transport protocol"
                >
                  <option value="http">Streamable HTTP (SSE fallback)</option>
                  <option value="sse">SSE</option>
                </select>
                <textarea
                  value={mcpDraft.authHeaders}
                  onChange={e => setMcpDraft(v => ({ ...v, authHeaders: e.target.value }))}
                  placeholder='Optional auth headers JSON, e.g. {"Authorization":"Bearer ..."}'
                  rows={2}
                />
                <button
                  type="submit"
                  className="toolbar-button full"
                  disabled={mcpAddMutation.isPending}
                >
                  {mcpAddMutation.isPending ? "Connecting…" : "Save MCP Connector"}
                </button>
              </form>
            )}

            {mcpError && <div className="mcp-error">{mcpError}</div>}

            <div className="lexed-list-stack">
              {mcpServers.length === 0 ? (
                <div className="lexed-empty-line">No custom MCP connectors linked yet.</div>
              ) : (
                mcpServers.map(server => (
                  <div key={server.id} className="lexed-list-item stacked">
                    <div className="lexed-item-split">
                      <div className="lexed-item-main">
                        <div className="lexed-item-title-row">
                          <Globe2 size={13} />
                          <strong>{server.name}</strong>
                          <span className="lexed-status-text tabular-nums">
                            {server.transport.toUpperCase()} · {server.toolCount} tools · {server.status}
                          </span>
                        </div>
                        <small className="lexed-mono-sub">{server.endpoint}</small>
                      </div>
                      <div className="lexed-item-controls">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={server.enabled}
                          aria-label={`Toggle connector ${server.name}`}
                          className={`lexed-switch compact ${server.enabled ? "on" : ""}`}
                          onClick={() => mcpToggleMutation.mutate({ id: server.id, enabled: !server.enabled })}
                        >
                          <span className="lexed-switch-thumb" />
                        </button>
                        <button
                          type="button"
                          className="lexed-icon-btn"
                          aria-label={`Refresh tools for ${server.name}`}
                          onClick={() => mcpRefreshMutation.mutate({ id: server.id })}
                          disabled={mcpRefreshMutation.isPending}
                        >
                          <RefreshCw size={13} />
                        </button>
                        <button
                          type="button"
                          className="lexed-icon-btn danger"
                          aria-label={`Delete connector ${server.name}`}
                          onClick={() => mcpRemoveMutation.mutate({ id: server.id })}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                    {(mcpToolsMap[server.id] ?? []).length > 0 && (
                      <div className="lexed-subtool-list">
                        {mcpToolsMap[server.id].slice(0, 6).map(tool => (
                          <div key={tool.name} className="lexed-subtool-row">
                            <strong>{tool.name}</strong>
                            <span>{tool.description || "Ready"}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === "data" && (
          <div className="settings-panel-body">
            <h3 className="settings-panel-title">Data controls</h3>

            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>Apps Activity &amp; History</strong>
                <p>
                  Turn conversation and voice activity on or off. Turning this off pauses saving new audio logs and disables most Connected Apps (MCP).
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={activityEnabled}
                aria-label="Toggle Lexed Apps Activity"
                className={`lexed-switch settings-blue-switch ${activityEnabled ? "on" : ""}`}
                onClick={() => updateSettingsMutation.mutate({ activityEnabled: !activityEnabled })}
              >
                <span className="lexed-switch-thumb" />
              </button>
            </div>

            <div className="lexed-tone-block">
              <span className="lexed-field-label">Auto-delete window</span>
              <div className="lexed-tone-row" role="radiogroup" aria-label="Auto-delete window">
                {[
                  { value: null, label: "Keep until deleted" },
                  { value: 3 as const, label: "3 months" },
                  { value: 18 as const, label: "18 months" },
                  { value: 36 as const, label: "36 months" },
                ].map(opt => (
                  <button
                    key={String(opt.value)}
                    type="button"
                    role="radio"
                    aria-checked={autoDeleteMonths === opt.value}
                    className={`lexed-tone-btn ${autoDeleteMonths === opt.value ? "active" : ""}`}
                    onClick={() => updateSettingsMutation.mutate({ autoDeleteMonths: opt.value })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="settings-section-divider" />

            <div className="settings-block">
              <div className="lexed-settings-row-head">
                <div className="lexed-settings-copy">
                  <strong>Saved Chats ({conversations.length})</strong>
                  <p>Delete individual conversation threads from your local workspace history.</p>
                </div>
              </div>
              <div className="lexed-list-stack">
                {conversations.map(chat => (
                  <div key={chat.id} className="lexed-list-item compact">
                    <div className="lexed-item-main">
                      <strong>{chat.title}</strong>
                      <small className="lexed-meta-line">
                        {chat.messageCount} messages · {chat.time}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="lexed-icon-btn danger"
                      aria-label={`Delete chat ${chat.title}`}
                      onClick={() => onDeleteConversation(chat.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="settings-block">
              <div className="lexed-settings-row-head">
                <div className="lexed-settings-copy">
                  <strong>Voice &amp; Audio Logs ({recordings.length})</strong>
                  <p>Review or delete specific spoken audio synthesis logs.</p>
                </div>
                {recordings.length > 0 && (
                  <button
                    type="button"
                    className="tiny-action danger"
                    onClick={() => clearRecordingsMutation.mutate()}
                  >
                    Clear all
                  </button>
                )}
              </div>
              <div className="lexed-list-stack">
                {recordings.length === 0 ? (
                  <div className="lexed-empty-line">No saved audio recordings.</div>
                ) : (
                  recordings.map(rec => (
                    <div key={rec.id} className="lexed-list-item compact">
                      <div className="lexed-item-main">
                        <strong>{rec.title}</strong>
                        <small className="lexed-meta-line">
                          {rec.provider} · {rec.voiceId} · {rec.tone} · {formatTimestamp(rec.createdAt)}
                        </small>
                        <p>{rec.transcriptPreview}</p>
                      </div>
                      <button
                        type="button"
                        className="lexed-icon-btn danger"
                        aria-label={`Delete recording ${rec.title}`}
                        onClick={() => deleteRecordingMutation.mutate({ id: rec.id })}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="settings-block">
              <div className="lexed-settings-row-head">
                <div className="lexed-settings-copy">
                  <strong>Your Public Links ({publicLinks.length})</strong>
                  <p>View, copy, open, or revoke individual chats or responses shared via public URLs.</p>
                </div>
              </div>
              <div className="lexed-list-stack">
                {publicLinks.length === 0 ? (
                  <div className="lexed-empty-line">
                    No public links created yet. Use Share on any chat or response to create one.
                  </div>
                ) : (
                  publicLinks.map(link => {
                    const shareUrl = `${window.location.origin}/share/${link.id}`;
                    return (
                      <div key={link.id} className="lexed-list-item">
                        <div className="lexed-item-main">
                          <div className="lexed-item-title-row">
                            <strong>{link.title}</strong>
                            <span className="lexed-status-text">
                              {link.kind === "response" ? "Single response" : "Full chat"} · {link.messages.length} msg
                            </span>
                          </div>
                          <small className="lexed-mono-sub">{shareUrl}</small>
                        </div>
                        <div className="lexed-item-controls">
                          <button
                            type="button"
                            className="lexed-icon-btn"
                            aria-label={`Copy public link for ${link.title}`}
                            onClick={() => {
                              void navigator.clipboard?.writeText(shareUrl);
                              toast.success("Public link copied.");
                            }}
                          >
                            <Copy size={13} />
                          </button>
                          <a
                            className="lexed-icon-btn"
                            href={`/share/${link.id}`}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open public link for ${link.title}`}
                          >
                            <ExternalLink size={13} />
                          </a>
                          <button
                            type="button"
                            className="lexed-icon-btn danger"
                            aria-label={`Delete public link ${link.title}`}
                            onClick={() => deletePublicLinkMutation.mutate({ id: link.id })}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === "account" && (
          <div className="settings-panel-body">
            <h3 className="settings-panel-title">Account</h3>

            <div className="settings-row">
              <div className="settings-row-copy">
                <strong>
                  Plan:{" "}
                  {planTier === "owner"
                    ? "Owner"
                    : planTier === "ultra" || hasUltra
                      ? `Lexed Ultra · ${ULTRA_DAILY_TOKENS.toLocaleString()} tokens/day`
                      : planTier === "pro" || hasPro
                        ? `Lexed Pro · ${PRO_DAILY_TOKENS.toLocaleString()} tokens/day`
                        : isGuest
                          ? "Guest (5 free uses)"
                          : "Free · 500 tokens/day"}
                </strong>
                <p>
                  {planTier === "owner"
                    ? "All models, Agent Mode, Lexed Code, and unlimited tokens are active."
                    : planTier === "ultra" || hasUltra
                      ? `${ULTRA_DAILY_TOKENS.toLocaleString()} daily token refresh, Nore 5.1, Nore 5.2, Agent Mode, all Pro models, and Lexed Code are active.`
                      : planTier === "pro" || hasPro
                        ? `Jaer 4.5, Jaer 4.8, Maer 4.3, Lexed Code, and ${PRO_DAILY_TOKENS.toLocaleString()} daily tokens are active. Upgrade to Ultra (${ULTRA_PRICE_LABEL}) for Nore 5.1, Nore 5.2, Agent Mode, and ${ULTRA_DAILY_TOKENS.toLocaleString()} tokens/day.`
                        : `Upgrade to Pro (${PRO_PRICE_LABEL} · ${PRO_DAILY_TOKENS.toLocaleString()} tokens/day) or Ultra (${ULTRA_PRICE_LABEL} · ${ULTRA_DAILY_TOKENS.toLocaleString()} tokens/day).`}
                </p>
              </div>
              {isGuest ? (
                <button
                  type="button"
                  className="tiny-action"
                  onClick={() => {
                    onClose();
                    onOpenLogin?.();
                  }}
                >
                  Sign in
                </button>
              ) : planTier === "owner" ? null : (
                <button
                  type="button"
                  className="tiny-action"
                  onClick={() => onOpenUpgrade?.()}
                >
                  {hasUltra ? "Manage Billing" : hasPro ? "Billing / Ultra" : "View Plans"}
                </button>
              )}
            </div>

            <div className="settings-section-divider" />

            <div className="settings-block" data-testid="saved-payment-methods">
              <div className="lexed-settings-row-head">
                <div className="lexed-settings-copy">
                  <strong>
                    Saved payment methods ({savedPaymentMethods.length} / {MAX_SAVED_PAYMENT_METHODS})
                  </strong>
                  <p>
                    CVC is strictly never saved. Saving a card ($0) never charges you unless you subscribe or buy a token pack. Maximum {MAX_SAVED_PAYMENT_METHODS} cards; delete any card anytime, even if you only have 1.
                  </p>
                </div>
                {!isGuest && savedPaymentMethods.length < MAX_SAVED_PAYMENT_METHODS && (
                  <button
                    type="button"
                    className="tiny-action"
                    onClick={() => {
                      setCardFormError("");
                      setShowAddCard(v => !v);
                    }}
                  >
                    <Plus size={12} /> {showAddCard ? "Cancel" : "Add card"}
                  </button>
                )}
              </div>

              {!isGuest && savedPaymentMethods.length >= MAX_SAVED_PAYMENT_METHODS && (
                <div className="lexed-empty-line">
                  Maximum of {MAX_SAVED_PAYMENT_METHODS} saved cards reached — delete one below if you want to add another.
                </div>
              )}

              {isGuest ? (
                <div className="lexed-empty-line">
                  Sign in to save a payment method or sync cards used during subscription checkout.
                </div>
              ) : (
                <>
                  {showAddCard && savedPaymentMethods.length < MAX_SAVED_PAYMENT_METHODS && (
                    <form
                      className="vault-form payment-add-form"
                      onSubmit={event => void handleSaveManualCard(event)}
                      autoComplete="on"
                    >
                      <input
                        value={cardHolderDraft}
                        onChange={e => setCardHolderDraft(e.target.value)}
                        placeholder="Cardholder name"
                        aria-label="Cardholder name"
                        autoComplete="cc-name"
                        maxLength={100}
                        required
                      />
                      <div className="payment-number-row">
                        <input
                          value={cardNumberDraft}
                          onChange={e =>
                            setCardNumberDraft(formatCardNumberDisplay(e.target.value))
                          }
                          placeholder="Card number (only last 4 digits stored)"
                          aria-label="Card number"
                          inputMode="numeric"
                          autoComplete="cc-number"
                          maxLength={23}
                          required
                        />
                        <span className="payment-brand-hint">
                          {formatCardBrandLabel(detectedCardBrand)}
                        </span>
                      </div>
                      <div className="payment-expiry-row">
                        <input
                          value={cardExpiryDraft}
                          onChange={e => {
                            const digits = stripNonDigits(e.target.value).slice(0, 4);
                            setCardExpiryDraft(
                              digits.length >= 3
                                ? `${digits.slice(0, 2)}/${digits.slice(2)}`
                                : digits
                            );
                          }}
                          placeholder="MM/YY"
                          aria-label="Expiration date (MM/YY)"
                          inputMode="numeric"
                          autoComplete="cc-exp"
                          maxLength={5}
                          required
                        />
                        <span className="payment-no-cvc-note">
                          CVC not stored · $0 no purchase
                        </span>
                      </div>
                      {cardFormError && (
                        <div className="mcp-error">{cardFormError}</div>
                      )}
                      <div className="payment-form-actions">
                        <button
                          type="submit"
                          className="payment-save-btn"
                          disabled={addPaymentMethodMutation.isPending}
                        >
                          {addPaymentMethodMutation.isPending
                            ? "Saving…"
                            : "Save as main card (No charge)"}
                        </button>
                        {stripeConfigured && (
                          <button
                            type="button"
                            className="tiny-action payment-stripe-setup-btn"
                            onClick={() => void handleStartStripeCardSetup()}
                            disabled={stripeSetupLoading}
                          >
                            <CreditCard size={12} />
                            {stripeSetupLoading
                              ? "Opening Stripe…"
                              : "Verify via Stripe ($0)"}
                          </button>
                        )}
                      </div>
                    </form>
                  )}

                  <div className="lexed-list-stack">
                    {paymentMethodsQuery.isLoading ? (
                      <div className="lexed-empty-line">Loading saved cards…</div>
                    ) : savedPaymentMethods.length === 0 ? (
                      <div className="lexed-empty-line">
                        No payment cards saved yet. Your card is saved automatically after subscription checkout or when you add one above.
                      </div>
                    ) : (
                      savedPaymentMethods.map(card => {
                        const showGreenCheck = shouldShowPaymentMethodCheck(card);
                        const expired = isCardExpired(card.expMonth, card.expYear);
                        const paused = card.status !== "active";
                        const busy =
                          setMainPaymentMethodMutation.isPending ||
                          setPaymentMethodStatusMutation.isPending ||
                          deletePaymentMethodMutation.isPending;
                        return (
                          <div
                            key={card.id}
                            className={`lexed-list-item payment-card-row ${card.isDefault ? "is-main" : ""} ${!showGreenCheck ? "is-unavailable" : ""}`}
                          >
                            <div className="lexed-item-main">
                              <div className="lexed-item-title-row">
                                <CreditCard size={14} className="payment-card-icon" />
                                <strong>
                                  {formatCardBrandLabel(card.brand)} •••• {card.last4}
                                </strong>
                                {card.isDefault && (
                                  <span className="payment-main-tag">Main</span>
                                )}
                                {showGreenCheck ? (
                                  <span
                                    className="payment-check-badge"
                                    title={
                                      card.isDefault
                                        ? "Active main payment method"
                                        : "Active usable card"
                                    }
                                    aria-label="Active usable card"
                                  >
                                    <CheckCircle2 size={13} />
                                    <span>{card.isDefault ? "Active · Main" : "Active"}</span>
                                  </span>
                                ) : (
                                  <span className="payment-warn-badge">
                                    {expired ? "Expired" : "Paused"}
                                  </span>
                                )}
                              </div>
                              <small className="lexed-meta-line">
                                {card.holderName} · Exp{" "}
                                {formatExpiryDisplay(card.expMonth, card.expYear)} ·{" "}
                                {card.source === "stripe_subscription"
                                  ? "Saved from subscription"
                                  : card.source === "stripe_setup"
                                    ? "Verified via Stripe ($0)"
                                    : "Saved without CVC"}
                              </small>
                            </div>

                            <div className="lexed-item-controls">
                              {!card.isDefault && !expired && (
                                <button
                                  type="button"
                                  className="tiny-action"
                                  disabled={busy}
                                  onClick={() => void handleSetMainCard(card)}
                                >
                                  Set main
                                </button>
                              )}
                              <button
                                type="button"
                                className="lexed-icon-btn"
                                title={paused ? "Activate card" : "Pause card"}
                                aria-label={
                                  paused
                                    ? `Activate ${formatCardBrandLabel(card.brand)} ending in ${card.last4}`
                                    : `Pause ${formatCardBrandLabel(card.brand)} ending in ${card.last4}`
                                }
                                disabled={busy}
                                onClick={() => void handleToggleCardStatus(card)}
                              >
                                {paused ? <PlayCircle size={13} /> : <PauseCircle size={13} />}
                              </button>
                              <button
                                type="button"
                                className="lexed-icon-btn danger"
                                title="Remove card"
                                aria-label={`Remove ${formatCardBrandLabel(card.brand)} ending in ${card.last4}`}
                                disabled={busy}
                                onClick={() => void handleDeleteCard(card)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="lexed-settings-footer-note">
              <ShieldCheck size={16} />
              <span className="flex-1">
                CVC numbers are never stored. Credentials, voice engine keys, and billing state remain strictly server-side.
              </span>
            </div>

            <div className="settings-block">
              <div className="settings-row-copy">
                <strong>Personalization sync</strong>
                <p>
                  Style presets ({baseStyle}), saved memories ({memories.length}), and active MCP connectors ({mcpServers.filter(s => s.enabled).length}) apply automatically across chat threads and Live voice sessions.
                </p>
              </div>
            </div>

            <div className="settings-done-row">
              <button type="button" className="tiny-action" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
