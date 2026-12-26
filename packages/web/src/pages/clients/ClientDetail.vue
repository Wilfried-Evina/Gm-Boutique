<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowLeft, Pencil, Phone, Mail, MapPin, CalendarDays, ShieldCheck, Download, Eye, FileText, Printer, CreditCard, Store, Check } from 'lucide-vue-next';
import type { IClient, IArticle, IRetrocessionSummary, IRetrocessionItem } from '@gm-boutique/shared';
import {
  getClient,
  getClientArticles,
  getClientRetrocessions,
} from '../../api/clients';
import { useNotificationsStore } from '../../stores/notifications';
import { formatCHF, formatDate } from '../../utils/format';
import DataTable, { type Column } from '../../components/ui/DataTable.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import ClientFormModal from '../../components/clients/ClientFormModal.vue';
import QrSignatureModal from '../../components/pos/QrSignatureModal.vue';
import ReceiptModal from '../../components/clients/ReceiptModal.vue';
import DigitalizationModal from '../../components/clients/DigitalizationModal.vue';
import BarcodePreviewModal from '../../components/articles/BarcodePreviewModal.vue';
import PdfPreviewModal from '../../components/ui/PdfPreviewModal.vue';
import ArticleFormModal from '../../components/articles/ArticleFormModal.vue';
import RetrocessionPaymentModal from '../../components/retrocessions/RetrocessionPaymentModal.vue';
import { createReceipt, getClientReceipts, type IReceipt } from '../../api/receipts';
import { updateClient, generateClientProfilePDF } from '../../api/clients';
import { apiClient } from '../../api/client';
import {
  getClientDocuments,
  fetchDocumentBlob,
  documentTypeLabel,
  sendDocumentEmail,
  sendClientProfileEmail,
  generateStockList,
  type IClientDocument,
} from '../../api/documents';
import type { RetrocessionPayResponse } from '../../api/retrocessions';

const route = useRoute();
const router = useRouter();
const notify = useNotificationsStore();

const client = ref<IClient | null>(null);
const articles = ref<IArticle[]>([]);
const retrocession = ref<IRetrocessionSummary | null>(null);
const receipts = ref<IReceipt[]>([]);
const documents = ref<IClientDocument[]>([]);
const loading = ref(true);

const depositedArticleIds = computed(() => {
  const ids = new Set<string>();
  receipts.value.filter(r => r.type === 'deposit').forEach(r => {
    r.articleIds.forEach((a: any) => ids.add(a._id || a));
  });
  return ids;
});

const restitutedArticleIds = computed(() => {
  const ids = new Set<string>();
  receipts.value.filter(r => r.type === 'restitution').forEach(r => {
    r.articleIds.forEach((a: any) => ids.add(a._id || a));
  });
  return ids;
});

const isGeneratingPdf = ref(false);
const validTabs = ['articles', 'retrocessions', 'receipts', 'documents'] as const;
type ClientTab = (typeof validTabs)[number];
const initialTab = validTabs.includes(route.query.tab as ClientTab)
  ? (route.query.tab as ClientTab)
  : 'articles';
const activeTab = ref<ClientTab>(initialTab);
const formOpen = ref(false);
const digitalizationModalOpen = ref(false);

const selectedArticles = ref<string[]>([]);
const signatureModalOpen = ref(false);
const signatureType = ref<'first_deposit' | 'standard'>('standard');
const pendingReceiptType = ref<'deposit' | 'restitution' | null>(null);

const selectedReceipt = ref<IReceipt | null>(null);
const receiptModalOpen = ref(false);

// Aperçu PDF (fiche cliente / quittance / document)
const pdfPreviewOpen = ref(false);
const pdfBlobUrl = ref('');
const pdfFileName = ref('');
const pdfPreviewTitle = ref('Fiche cliente');

// Modale de règlement de rétrocession
const selectedRetroArticles = ref<string[]>([]);
const retroPaymentModalOpen = ref(false);
const retroArticlesToPay = ref<Array<IRetrocessionItem & { description?: string }>>([]);

const clientId = computed(() => route.params.id as string);
const fullName = computed(() =>
  client.value ? `${client.value.firstName} ${client.value.lastName}` : ''
);

const canRestitute = computed(() => {
  if (selectedArticles.value.length === 0) return false;
  return selectedArticles.value.every(id => {
    const article = articles.value.find(a => a._id === id);
    return article && ['deposited', 'on_sale', 'expired'].includes(article.status);
  });
});

const articleColumns: Column[] = [
  { key: 'barcode', label: 'Code', width: '130px' },
  { key: 'brand', label: 'Marque', sortable: true },
  { key: 'type', label: 'Type' },
  { key: 'color', label: 'Couleur' },
  { key: 'size', label: 'Taille' },
  { key: 'description', label: 'Description' },
  { key: 'clientPrice', label: 'Gain (CHF)', align: 'right', sortable: true },
  { key: 'status', label: 'Statut', align: 'center' },
  { key: 'remboursement', label: 'Remboursement', width: '118px' },
  { key: 'createdAt', label: 'Déposé le', width: '120px', sortable: true },
  { key: 'article_actions', label: '', align: 'right' as const },
];

const retroColumns: Column[] = [
  { key: 'select', label: '', width: '44px', align: 'center' },
  { key: 'article', label: 'Article', sortable: true },
  { key: 'saleDate', label: 'Vendu le', width: '120px', sortable: true },
  { key: 'finalSalePrice', label: 'Prix vente', align: 'right', sortable: true },
  { key: 'finalClientAmount', label: 'Montant cliente', align: 'right', sortable: true },
  { key: 'retrocessionPaid', label: 'Remboursement', align: 'center', width: '150px' },
  { key: 'actions', label: '', align: 'right', width: '150px' },
];

// Filtre par période (date de vente)
const retroFrom = ref('');
const retroTo = ref('');

// Lignes enrichies (description depuis l'article) + filtrées par période.
const retroItemsView = computed(() => {
  const items = retrocession.value?.items ?? [];
  const from = retroFrom.value ? new Date(retroFrom.value) : null;
  const to = retroTo.value ? new Date(retroTo.value + 'T23:59:59') : null;
  return items
    .map((it) => ({
      ...it,
      description: articles.value.find((a) => a._id === it.articleId)?.description ?? '',
    }))
    .filter((it) => {
      if (!it.saleDate) return true;
      const d = new Date(it.saleDate);
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    });
});

const unpaidRetroItems = computed(() => retroItemsView.value.filter((it) => !it.retrocessionPaid));

// Remboursement de chaque article vendu, pour l'afficher aussi dans l'onglet Articles.
const retroByArticle = computed(() => new Map((retrocession.value?.items ?? []).map((it) => [it.articleId, it])));

// Tout ce qui reste à rembourser, sans tenir compte du filtre par période (bandeau en haut de page).
const allUnpaidRetroItems = computed(() =>
  (retrocession.value?.items ?? [])
    .filter((it) => !it.retrocessionPaid)
    .map((it) => ({ ...it, description: articles.value.find((a) => a._id === it.articleId)?.description ?? '' }))
);

const allUnpaidRetroSelected = computed(() => {
  return (
    unpaidRetroItems.value.length > 0 &&
    unpaidRetroItems.value.every((it) => selectedRetroArticles.value.includes(it.articleId))
  );
});

const someUnpaidRetroSelected = computed(() => {
  return (
    !allUnpaidRetroSelected.value &&
    unpaidRetroItems.value.some((it) => selectedRetroArticles.value.includes(it.articleId))
  );
});

const selectedRetroItems = computed(() =>
  unpaidRetroItems.value.filter((it) => selectedRetroArticles.value.includes(it.articleId))
);

const selectedRetroTotal = computed(() =>
  selectedRetroItems.value.reduce((sum, it) => sum + (it.finalClientAmount ?? 0), 0)
);

function toggleRetroSelectAll(e: Event) {
  const checked = (e.target as HTMLInputElement).checked;
  if (checked) {
    selectedRetroArticles.value = unpaidRetroItems.value.map((it) => it.articleId);
  } else {
    selectedRetroArticles.value = [];
  }
}

function toggleRetroRow(articleId: string) {
  if (selectedRetroArticles.value.includes(articleId)) {
    selectedRetroArticles.value = selectedRetroArticles.value.filter((id) => id !== articleId);
  } else {
    selectedRetroArticles.value = [...selectedRetroArticles.value, articleId];
  }
}

function openRetroPayment(items: Array<IRetrocessionItem & { description?: string }>) {
  const unpaid = items.filter((it) => !it.retrocessionPaid);
  if (unpaid.length === 0) {
    notify.info('Aucun article à rembourser.');
    return;
  }
  retroArticlesToPay.value = unpaid;
  retroPaymentModalOpen.value = true;
}

async function handleRetroPaymentSuccess(res: RetrocessionPayResponse) {
  retrocession.value = res.summary;
  selectedRetroArticles.value = [];

  getClientDocuments(clientId.value)
    .then((docs) => {
      documents.value = docs.filter((d) => d.type !== 'client_profile');
    })
    .catch(() => {});
  getClientArticles(clientId.value)
    .then((arts) => {
      articles.value = arts;
    })
    .catch(() => {});

  if (res.documentId) {
    await previewRetroReceipt(res.documentId);
  }
}

async function previewRetroReceipt(documentId: string) {
  try {
    const blob = await fetchDocumentBlob(documentId);
    if (pdfBlobUrl.value) window.URL.revokeObjectURL(pdfBlobUrl.value);
    pdfBlobUrl.value = window.URL.createObjectURL(blob);
    pdfFileName.value = 'Quittance_Retrocession.pdf';
    pdfPreviewTitle.value = 'Quittance de remboursement';
    pdfPreviewOpen.value = true;
  } catch {
    notify.error('Erreur lors de l’ouverture de la quittance.');
  }
}

function resetRetroFilter() {
  retroFrom.value = '';
  retroTo.value = '';
}

// Articles restitués à la cliente (non vendus)
const returnedArticles = computed(() => articles.value.filter((a) => a.status === 'returned'));

// Impression du relevé de rétrocession (document autonome).
// Ce relevé peut être remis à la déposante : jamais le prix de vente, seulement son gain.
function printRetroStatement() {
  if (!client.value || !retrocession.value) return;
  const c = client.value;
  const r = retrocession.value;
  const rows = retroItemsView.value
    .map(
      (it) => `<tr>
        <td>${it.brand} · ${it.type}${it.description ? ' — ' + it.description : ''}</td>
        <td>${formatDate(it.saleDate)}</td>
        <td class="r">${formatCHF(it.finalClientAmount)}</td>
        <td>${it.retrocessionPaid ? 'Remboursé' : 'À rembourser'}</td>
      </tr>`
    )
    .join('');

  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8" />
    <title>Relevé de rétrocession — ${c.firstName} ${c.lastName}</title>
    <style>
      body { font-family: system-ui, sans-serif; color: #111; padding: 32px; }
      h1 { font-size: 20px; margin: 0; }
      .muted { color: #666; }
      .head { display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px solid #111; padding-bottom:12px; margin-bottom:20px; }
      .sum { display:flex; gap:24px; margin: 16px 0 24px; }
      .sum > div { border:1px solid #ddd; border-radius:8px; padding:12px 16px; }
      .sum .big { font-size:22px; font-weight:700; }
      table { width:100%; border-collapse:collapse; font-size:13px; }
      th, td { text-align:left; padding:8px 10px; border-bottom:1px solid #eee; }
      th { color:#666; font-weight:600; }
      .r { text-align:right; }
      @media print { body { padding:0; } }
    </style></head><body>
    <div class="head">
      <div><h1>Relevé de rétrocession</h1><p class="muted">GMBoutique · ${formatDate(new Date())}</p></div>
      <div style="text-align:right"><strong>${c.firstName} ${c.lastName}</strong><br /><span class="muted">${c.referenceNumber}</span></div>
    </div>
    <div class="sum">
      <div><div class="muted">Total des gains</div><div class="big">${formatCHF(r.totalRetrocessions)}</div></div>
      <div><div class="muted">Déjà remboursé</div><div class="big">${formatCHF(r.totalPaid)}</div></div>
      <div><div class="muted">Reste à rembourser</div><div class="big">${formatCHF(r.remainingToPay)}</div></div>
    </div>
    <table>
      <thead><tr><th>Article</th><th>Date de vente</th><th class="r">Gain</th><th>Statut</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4" class="muted">Aucun article vendu.</td></tr>'}</tbody>
    </table>
    </body></html>`;

  const w = window.open('', '_blank');
  if (!w) {
    notify.error('Autorise les fenêtres pop-up pour imprimer le relevé.');
    return;
  }
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

const documentColumns: Column[] = [
  { key: 'type', label: 'Type', sortable: true },
  { key: 'referenceNumber', label: 'Référence', width: '140px' },
  { key: 'createdAt', label: 'Généré le', width: '130px', sortable: true },
  { key: 'sentByEmail', label: 'Envoi', align: 'center', width: '140px' },
  { key: 'actions', label: '', align: 'right', width: '130px' },
];

async function load() {
  loading.value = true;
  try {
    const [c, a, r, rcpts, docs] = await Promise.all([
      getClient(clientId.value),
      getClientArticles(clientId.value).catch(() => [] as IArticle[]),
      getClientRetrocessions(clientId.value).catch(() => null),
      getClientReceipts(clientId.value).catch(() => [] as IReceipt[]),
      getClientDocuments(clientId.value).catch(() => [] as IClientDocument[])
    ]);
    client.value = c;
    articles.value = a;
    retrocession.value = r;
    receipts.value = rcpts;
    documents.value = docs.filter(d => d.type !== 'client_profile');
  } catch {
    notify.error('Cliente introuvable.');
    router.push('/clients');
  } finally {
    loading.value = false;
  }
}

function onSaved(updated: IClient) {
  client.value = updated;
}

function openCguSignature() {
  signatureType.value = 'first_deposit';
  pendingReceiptType.value = null;
  signatureModalOpen.value = true;
}

function generateReceipt(type: 'deposit' | 'restitution') {
  if (selectedArticles.value.length === 0) {
    notify.error("Veuillez sélectionner au moins un article.");
    return;
  }

  if (type === 'deposit') {
    const hasHistorical = selectedArticles.value.some(id => {
      const a = articles.value.find(art => art._id === id);
      return a && a.isHistorical;
    });
    if (hasHistorical) {
      notify.error("Les articles issus d'une digitalisation historique ne peuvent pas faire l'objet d'un bon de dépôt.");
      return;
    }

    const alreadyDeposited = selectedArticles.value.some(id => depositedArticleIds.value.has(id));
    if (alreadyDeposited) {
      notify.error("Certains articles sélectionnés ont déjà fait l'objet d'un bon de dépôt.");
      return;
    }
  } else if (type === 'restitution') {
    const alreadyRestituted = selectedArticles.value.some(id => restitutedArticleIds.value.has(id));
    if (alreadyRestituted) {
      notify.error("Certains articles sélectionnés ont déjà fait l'objet d'un bon de restitution.");
      return;
    }
  }

  signatureType.value = 'standard';
  pendingReceiptType.value = type;
  signatureModalOpen.value = true;
}

async function handleSignatureReceived(payload: { signatureBase64: string; cguAccepted: boolean }) {
  if (signatureType.value === 'first_deposit') {
    try {
      await updateClient(clientId.value, {
        cguAccepted: payload.cguAccepted,
        cguAcceptedAt: new Date().toISOString(),
        signatureData: payload.signatureBase64,
      } as any);
      notify.success('CGU acceptées avec succès.');
      load();
    } catch {
      notify.error("Erreur lors de l'enregistrement de la signature.");
    }
  } else if (pendingReceiptType.value) {
    try {
      await createReceipt({
        clientId: clientId.value,
        type: pendingReceiptType.value,
        articleIds: selectedArticles.value,
        signatureData: payload.signatureBase64
      });
      notify.success(pendingReceiptType.value === 'deposit' ? 'Bon de dépôt généré.' : 'Bon de restitution généré.');
      selectedArticles.value = [];
      load();
    } catch {
      notify.error("Erreur lors de la génération du bon.");
    }
  }
  signatureModalOpen.value = false;
}

async function openClientProfilePreview() {
  if (isGeneratingPdf.value) return;
  isGeneratingPdf.value = true;
  try {
    const doc = await generateClientProfilePDF(clientId.value);

    // Récupère le PDF en blob (auth via token) pour l'aperçu iframe.
    const token = localStorage.getItem('access_token');
    const response = await fetch(`${apiClient.defaults.baseURL}/documents/${doc._id}/download`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (!response.ok) throw new Error("Erreur de téléchargement");

    const blob = await response.blob();
    if (pdfBlobUrl.value) window.URL.revokeObjectURL(pdfBlobUrl.value);
    pdfBlobUrl.value = window.URL.createObjectURL(blob);
    pdfFileName.value = `Fiche_Cliente_${doc.referenceNumber}.pdf`;
    pdfPreviewTitle.value = 'Fiche cliente';
    pdfPreviewOpen.value = true;
    // Rafraîchit la liste de l'onglet Documents pour y voir le nouveau PDF (sauf les fiches).
    documents.value = await getClientDocuments(clientId.value)
      .then(docs => docs.filter(d => d.type !== 'client_profile'))
      .catch(() => documents.value);
  } catch (error) {
    notify.error('Erreur lors de la génération du PDF.');
  } finally {
    isGeneratingPdf.value = false;
  }
}

// Fiche « Articles en boutique » : aperçu, impression et envoi par email.
const isGeneratingStockList = ref(false);
const previewEmailDoc = ref<IClientDocument | null>(null);

async function openStockList() {
  if (isGeneratingStockList.value) return;
  isGeneratingStockList.value = true;
  try {
    const doc = await generateStockList(clientId.value);
    const blob = await fetchDocumentBlob(doc._id);
    if (pdfBlobUrl.value) window.URL.revokeObjectURL(pdfBlobUrl.value);
    pdfBlobUrl.value = window.URL.createObjectURL(blob);
    pdfFileName.value = `Articles_en_boutique_${client.value?.referenceNumber ?? ''}.pdf`;
    pdfPreviewTitle.value = 'Articles en boutique';
    previewEmailDoc.value = doc;
    pdfPreviewOpen.value = true;
    documents.value = await getClientDocuments(clientId.value)
      .then((docs) => docs.filter((d) => d.type !== 'client_profile'))
      .catch(() => documents.value);
  } catch {
    notify.error('Erreur lors de la création de la fiche.');
  } finally {
    isGeneratingStockList.value = false;
  }
}

async function sendPreviewByEmail() {
  if (!previewEmailDoc.value) return;
  await handleSendDocumentEmail(previewEmailDoc.value);
  const sent = documents.value.find((d) => d._id === previewEmailDoc.value?._id);
  if (sent?.sentByEmail) previewEmailDoc.value = { ...previewEmailDoc.value, sentByEmail: true };
}

function onPreviewClose() {
  previewEmailDoc.value = null;
  pdfPreviewOpen.value = false;
  if (pdfBlobUrl.value) {
    window.URL.revokeObjectURL(pdfBlobUrl.value);
    pdfBlobUrl.value = '';
  }
}

// --- Onglet Documents ---
async function previewDocument(doc: IClientDocument) {
  try {
    const blob = await fetchDocumentBlob(doc._id);
    if (pdfBlobUrl.value) window.URL.revokeObjectURL(pdfBlobUrl.value);
    pdfBlobUrl.value = window.URL.createObjectURL(blob);
    pdfFileName.value = `${documentTypeLabel(doc.type)}_${doc.referenceNumber}.pdf`;
    pdfPreviewTitle.value = documentTypeLabel(doc.type);
    pdfPreviewOpen.value = true;
  } catch {
    notify.error('Erreur lors de l’ouverture du document.');
  }
}

async function downloadDocument(doc: IClientDocument) {
  try {
    const blob = await fetchDocumentBlob(doc._id);
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${documentTypeLabel(doc.type)}_${doc.referenceNumber}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  } catch {
    notify.error('Erreur lors du téléchargement du document.');
  }
}

const sendingEmailDocId = ref<string | null>(null);
const isSendingProfileEmail = ref(false);

async function handleSendDocumentEmail(doc: IClientDocument) {
  let targetEmail = client.value?.email;
  if (!targetEmail) {
    const input = prompt("Cette cliente n'a pas d'email enregistré. Veuillez saisir l'adresse email destinataire :");
    if (!input || !input.trim()) return;
    targetEmail = input.trim();
  }

  sendingEmailDocId.value = doc._id;
  try {
    const res = await sendDocumentEmail(doc._id, targetEmail);
    notify.success(`Document envoyé par email avec succès à ${targetEmail}`);
    // Mettre à jour l'état local du document
    const found = documents.value.find((d) => d._id === doc._id);
    if (found) {
      found.sentByEmail = true;
      found.sentAt = new Date().toISOString();
    }
  } catch (error: any) {
    notify.error(error.response?.data?.message || "Erreur lors de l'envoi de l'email.");
  } finally {
    sendingEmailDocId.value = null;
  }
}

async function handleSendProfileEmail() {
  if (isSendingProfileEmail.value) return;
  let targetEmail = client.value?.email;
  if (!targetEmail) {
    const input = prompt("Cette cliente n'a pas d'email enregistré. Veuillez saisir l'adresse email destinataire :");
    if (!input || !input.trim()) return;
    targetEmail = input.trim();
  }

  isSendingProfileEmail.value = true;
  try {
    await sendClientProfileEmail(clientId.value, targetEmail);
    notify.success(`Fiche déposante envoyée par email à ${targetEmail}`);
  } catch (error: any) {
    notify.error(error.response?.data?.message || "Erreur lors de l'envoi de l'email.");
  } finally {
    isSendingProfileEmail.value = false;
  }
}

watch(clientId, load);
onMounted(load);
onUnmounted(() => {
  if (pdfBlobUrl.value) window.URL.revokeObjectURL(pdfBlobUrl.value);
});

const isBarcodeModalOpen = ref(false);
const selectedBarcode = ref<string | null>(null);
const selectedArticleForBarcode = ref<any>(null);

const openBarcode = (item: any) => {
  selectedBarcode.value = item.barcode;
  selectedArticleForBarcode.value = item;
  isBarcodeModalOpen.value = true;
};

const isEditArticleModalOpen = ref(false);
const articleToEdit = ref<any>(null);

const openEditArticle = (item: any) => {
  articleToEdit.value = item;
  isEditArticleModalOpen.value = true;
};

const onArticleEdited = () => {
  isEditArticleModalOpen.value = false;
  articleToEdit.value = null;
  load();
};
</script>

<template>
  <div class="w-full">
    <button
      class="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground transition-colors mb-5"
      @click="router.push('/clients')"
    >
      <ArrowLeft class="w-4 h-4" :stroke-width="1.75" />
      Retour aux clientes
    </button>

    <div v-if="loading" class="text-muted-foreground text-sm py-20 text-center">Chargement…</div>

    <template v-else-if="client">
      <!-- En-tête -->
      <div class="flex items-start justify-between gap-4 flex-wrap mb-6">
        <div class="flex items-center gap-4">
          <div class="w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-lg font-semibold text-primary">
            {{ client.firstName.charAt(0) }}{{ client.lastName.charAt(0) }}
          </div>
          <div>
            <h1 class="text-2xl font-semibold tracking-tight text-foreground">{{ fullName }}</h1>
            <span class="inline-flex items-center mt-1 px-2.5 py-1 rounded-md bg-black/5 font-mono text-[12px] font-semibold text-foreground">
              {{ client.referenceNumber }}
            </span>
          </div>
        </div>
        <div class="flex gap-2 flex-wrap">
          <button
            class="inline-flex items-center gap-2 h-10 px-4 rounded-lg text-[13px] font-medium border border-border bg-card hover:bg-black/[0.03] transition-colors"
            @click="openStockList"
            :disabled="isGeneratingStockList"
          >
            <Store v-if="!isGeneratingStockList" class="w-4 h-4" :stroke-width="1.75" />
            <span v-else class="w-4 h-4 border-2 border-foreground/30 border-t-foreground rounded-full animate-spin"></span>
            {{ isGeneratingStockList ? 'Création…' : 'Articles en boutique' }}
          </button>
          <button
            class="inline-flex items-center gap-2 h-10 px-4 rounded-lg text-[13px] font-medium border border-border bg-card hover:bg-black/[0.03] transition-colors"
            @click="openClientProfilePreview"
            :disabled="isGeneratingPdf"
          >
            <Download v-if="!isGeneratingPdf" class="w-4 h-4" :stroke-width="1.75" />
            <span v-else class="w-4 h-4 border-2 border-foreground/30 border-t-foreground rounded-full animate-spin"></span>
            {{ isGeneratingPdf ? 'Génération...' : 'Fiche PDF' }}
          </button>
          <button
            v-if="client.isDigitalized"
            class="inline-flex items-center gap-2 h-10 px-4 rounded-lg text-[13px] font-medium border border-border bg-emerald-50 text-emerald-700 hover:bg-emerald-100 transition-colors"
            @click="digitalizationModalOpen = true"
          >
            Digitaliser une fiche
          </button>

          <button
            class="inline-flex items-center gap-2 h-10 px-4 rounded-lg text-[13px] font-medium border border-border bg-card hover:bg-black/[0.03] transition-colors"
            @click="formOpen = true"
          >
            <Pencil class="w-4 h-4" :stroke-width="1.75" />
            Modifier
          </button>
        </div>
      </div>

      <!-- Ce qui reste à rembourser : visible quel que soit l'onglet -->
      <div
        v-if="retrocession && retrocession.remainingToPay > 0"
        class="flex items-center justify-between gap-4 flex-wrap rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 mb-6"
      >
        <p class="text-[14px] text-amber-900">
          <span class="font-semibold">{{ allUnpaidRetroItems.length }} article{{ allUnpaidRetroItems.length > 1 ? 's' : '' }} vendu{{ allUnpaidRetroItems.length > 1 ? 's' : '' }} à rembourser</span>
          : {{ formatCHF(retrocession.remainingToPay) }}
        </p>
        <button
          class="inline-flex items-center gap-1.5 h-9 px-4 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-[13px] font-medium transition-colors shadow-sm"
          @click="openRetroPayment(allUnpaidRetroItems)"
        >
          <CreditCard class="w-4 h-4" />
          Rembourser
        </button>
      </div>

      <!-- Informations personnelles -->
      <div class="bg-card rounded-xl border border-border/60 shadow-sm p-6 mb-6">
        <h2 class="text-sm font-semibold text-foreground mb-4">Informations personnelles</h2>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-4">
          <div class="flex items-center gap-3">
            <Phone class="w-4 h-4 text-muted-foreground shrink-0" :stroke-width="1.5" />
            <span class="text-[13px] text-foreground">{{ client.phone }}</span>
          </div>
          <div class="flex items-center gap-3">
            <Mail class="w-4 h-4 text-muted-foreground shrink-0" :stroke-width="1.5" />
            <span class="text-[13px]" :class="client.email ? 'text-foreground' : 'text-muted-foreground/60'">{{ client.email || 'Non renseigné' }}</span>
          </div>
          <div class="flex items-center gap-3">
            <MapPin class="w-4 h-4 text-muted-foreground shrink-0" :stroke-width="1.5" />
            <span class="text-[13px]" :class="client.address ? 'text-foreground' : 'text-muted-foreground/60'">{{ client.address || 'Non renseignée' }}</span>
          </div>
          <div class="flex items-center gap-3">
            <CalendarDays class="w-4 h-4 text-muted-foreground shrink-0" :stroke-width="1.5" />
            <span class="text-[13px] text-foreground">Inscrite le {{ formatDate(client.createdAt) }}</span>
          </div>
          <div class="flex items-center gap-3">
            <ShieldCheck class="w-4 h-4 shrink-0" :class="client.cguAccepted ? 'text-emerald-600' : 'text-muted-foreground'" :stroke-width="1.5" />
            <span class="text-[13px] text-foreground">
              CGU {{ client.cguAccepted ? 'acceptées' : 'non acceptées' }}
              <span v-if="client.cguAccepted && client.cguAcceptedAt" class="text-muted-foreground"> ({{ formatDate(client.cguAcceptedAt) }})</span>
            </span>
          </div>
        </div>
      </div>

      <!-- Onglets -->
      <div class="flex items-center gap-1 border-b border-border/60 mb-5">
        <button
          class="px-4 py-2.5 text-[13px] font-medium border-b-2 -mb-px transition-colors"
          :class="activeTab === 'articles' ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'"
          @click="activeTab = 'articles'"
        >
          Articles <span class="text-muted-foreground/60">({{ articles.length }})</span>
        </button>
        <button
          class="px-4 py-2.5 text-[13px] font-medium border-b-2 -mb-px transition-colors"
          :class="activeTab === 'retrocessions' ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'"
          @click="activeTab = 'retrocessions'"
        >
          Rétrocessions
          <span
            v-if="allUnpaidRetroItems.length > 0"
            class="ml-1 inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-semibold"
            :title="`${allUnpaidRetroItems.length} à rembourser`"
          >{{ allUnpaidRetroItems.length }}</span>
        </button>
        <button
          class="px-4 py-2.5 text-[13px] font-medium border-b-2 -mb-px transition-colors"
          :class="activeTab === 'receipts' ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'"
          @click="activeTab = 'receipts'"
        >
          Bons & Reçus
        </button>
        <button
          class="px-4 py-2.5 text-[13px] font-medium border-b-2 -mb-px transition-colors"
          :class="activeTab === 'documents' ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'"
          @click="activeTab = 'documents'"
        >
          Documents <span class="text-muted-foreground/60">({{ documents.length }})</span>
        </button>
      </div>

      <!-- Onglet Articles -->
      <div v-if="activeTab === 'articles'">
        <div class="flex items-center justify-between mb-4">
          <div class="text-sm font-medium">
            <span v-if="selectedArticles.length > 0">{{ selectedArticles.length }} sélectionné(s)</span>
          </div>
          <div class="flex gap-2" v-if="selectedArticles.length > 0">
            <button class="h-9 px-3 bg-black text-white rounded-md text-xs font-medium hover:bg-gray-800" @click="generateReceipt('deposit')">
              Générer Bon de Dépôt
            </button>
            <button v-if="canRestitute" class="h-9 px-3 bg-white border border-gray-300 rounded-md text-xs font-medium hover:bg-gray-50" @click="generateReceipt('restitution')">
              Restituer Articles
            </button>
          </div>
        </div>
        <DataTable 
          :columns="articleColumns" 
          :rows="articles" 
          row-key="_id" 
          empty-text="Aucun article déposé."
          selectable
          v-model:selected="selectedArticles"
        >
          <template #cell-barcode="{ row: item }">
            <div class="flex items-center font-mono text-[12px] text-foreground">
              {{ item.barcode }}
              <button @click="openBarcode(item)" class="ml-2 text-muted-foreground hover:text-foreground" title="Voir code-barres">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm14 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z"></path>
                </svg>
              </button>
            </div>
          </template>
          <template #cell-brand="{ value }">
            <span class="font-medium text-foreground">{{ value }}</span>
          </template>
          <template #cell-clientPrice="{ value }">
            <span class="whitespace-nowrap">{{ formatCHF(value) }}</span>
          </template>
          <template #cell-status="{ value }">
            <StatusBadge :status="value" />
          </template>
          <template #cell-remboursement="{ row: item }">
            <template v-if="item.status === 'sold'">
              <span
                v-if="retroByArticle.get(item._id)?.retrocessionPaid ?? item.retrocessionPaid"
                class="inline-flex flex-col text-[12px] leading-tight whitespace-nowrap"
              >
                <span class="inline-flex items-center gap-1 font-medium text-emerald-700">
                  <Check class="w-3.5 h-3.5" :stroke-width="2.25" />
                  Remboursé
                </span>
                <span
                  v-if="retroByArticle.get(item._id)?.retrocessionPaidAt ?? item.retrocessionPaidAt"
                  class="text-muted-foreground"
                >
                  le {{ formatDate((retroByArticle.get(item._id)?.retrocessionPaidAt ?? item.retrocessionPaidAt)!) }}
                </span>
              </span>
              <button
                v-else-if="retroByArticle.get(item._id)"
                class="inline-flex items-center h-7 px-2.5 rounded-md border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 text-[12px] font-medium whitespace-nowrap transition-colors"
                title="Pas encore remboursé"
                @click="openRetroPayment([{ ...retroByArticle.get(item._id)!, description: item.description ?? '' }])"
              >
                Rembourser
              </button>
              <span v-else class="text-[12px] font-medium text-amber-700 whitespace-nowrap">À rembourser</span>
            </template>
            <span v-else class="text-muted-foreground/50">—</span>
          </template>
          <template #cell-createdAt="{ value }">
            <span class="text-muted-foreground">{{ formatDate(value) }}</span>
          </template>
          <template #cell-article_actions="{ row: item }">
            <div class="flex justify-end">
              <button
                v-if="['deposited', 'on_sale'].includes(item.status) || item.isHistorical"
                @click="openEditArticle(item)"
                class="text-xs font-medium text-gray-500 hover:text-black border border-gray-200 rounded px-2 py-1 hover:border-gray-400 transition-colors"
              >
                Modifier
              </button>
            </div>
          </template>
        </DataTable>
      </div>
      <div v-else-if="activeTab === 'retrocessions'">
        <template v-if="retrocession && retrocession.totalArticlesSold > 0">
          <!-- Résumé financier -->
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
            <div class="bg-card rounded-xl border border-border/60 shadow-sm p-4">
              <p class="text-[12px] text-muted-foreground">Total gains déposante</p>
              <p class="text-xl font-semibold text-foreground mt-1">{{ formatCHF(retrocession.totalRetrocessions) }}</p>
            </div>
            <div class="bg-card rounded-xl border border-border/60 shadow-sm p-4">
              <p class="text-[12px] text-muted-foreground">Déjà remboursé</p>
              <p class="text-xl font-semibold text-emerald-700 mt-1">{{ formatCHF(retrocession.totalPaid) }}</p>
            </div>
            <div class="bg-card rounded-xl border border-border/60 shadow-sm p-4">
              <p class="text-[12px] text-muted-foreground">Reste à rembourser</p>
              <p class="text-xl font-semibold mt-1" :class="retrocession.remainingToPay > 0 ? 'text-amber-700' : 'text-emerald-700'">
                {{ formatCHF(retrocession.remainingToPay) }}
              </p>
            </div>
          </div>

          <!-- Barre d'actions : filtre période + impression + règlement (1, sélection ou tout) -->
          <div class="flex items-end justify-between gap-4 flex-wrap mb-4">
            <div class="flex items-end gap-2">
              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-medium text-muted-foreground">Du</label>
                <input v-model="retroFrom" type="date" class="h-9 px-2.5 bg-card border border-border rounded-md text-[13px] outline-none focus:ring-1 focus:ring-foreground/20" />
              </div>
              <div class="flex flex-col gap-1">
                <label class="text-[11px] font-medium text-muted-foreground">Au</label>
                <input v-model="retroTo" type="date" class="h-9 px-2.5 bg-card border border-border rounded-md text-[13px] outline-none focus:ring-1 focus:ring-foreground/20" />
              </div>
              <button
                v-if="retroFrom || retroTo"
                class="h-9 px-2.5 text-[12px] text-muted-foreground hover:text-foreground transition-colors"
                @click="resetRetroFilter"
              >
                Réinitialiser
              </button>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
              <button
                class="inline-flex items-center gap-2 h-9 px-3 rounded-lg text-[13px] font-medium border border-border bg-card hover:bg-black/[0.03] transition-colors"
                @click="printRetroStatement"
              >
                <Printer class="w-4 h-4" :stroke-width="1.75" />
                Imprimer le relevé
              </button>

              <!-- Régler uniquement les articles cochés -->
              <button
                v-if="selectedRetroItems.length > 0"
                class="inline-flex items-center gap-1.5 h-9 px-3.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-[13px] font-medium transition-colors shadow-sm"
                @click="openRetroPayment(selectedRetroItems)"
              >
                <CreditCard class="w-4 h-4" />
                <span>Rembourser la sélection ({{ selectedRetroItems.length }}) · {{ formatCHF(selectedRetroTotal) }}</span>
              </button>

              <!-- Tout régler (ou ouvrir la modale pour choisir) -->
              <button
                v-if="retrocession.remainingToPay > 0"
                class="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg text-[13px] font-medium transition-colors"
                :class="
                  selectedRetroItems.length > 0
                    ? 'border border-border bg-card hover:bg-black/[0.03] text-foreground'
                    : 'bg-emerald-700 hover:bg-emerald-800 text-white shadow-sm'
                "
                @click="openRetroPayment(unpaidRetroItems)"
              >
                <CreditCard class="w-4 h-4" />
                <span>Tout rembourser · {{ formatCHF(retrocession.remainingToPay) }}</span>
              </button>
            </div>
          </div>

          <!-- Détail par article -->
          <DataTable :columns="retroColumns" :rows="retroItemsView" row-key="articleId" empty-text="Aucun article vendu sur cette période.">
            <template #head-select>
              <input
                v-if="unpaidRetroItems.length > 0"
                type="checkbox"
                class="w-4 h-4 rounded border-gray-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                :checked="allUnpaidRetroSelected"
                :indeterminate="someUnpaidRetroSelected"
                title="Sélectionner tous les articles en attente"
                @change="toggleRetroSelectAll"
              />
            </template>
            <template #cell-select="{ row }">
              <input
                v-if="!row.retrocessionPaid"
                type="checkbox"
                class="w-4 h-4 rounded border-gray-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                :checked="selectedRetroArticles.includes(row.articleId)"
                @change="toggleRetroRow(row.articleId)"
              />
            </template>
            <template #cell-article="{ row }">
              <span class="font-medium text-foreground">{{ row.brand }} · {{ row.type }}</span>
              <span class="block text-[11px] text-muted-foreground">{{ row.description || row.barcode }}</span>
            </template>
            <template #cell-saleDate="{ value }">
              <span class="text-muted-foreground">{{ formatDate(value) }}</span>
            </template>
            <template #cell-finalSalePrice="{ value }">{{ formatCHF(value) }}</template>
            <template #cell-finalClientAmount="{ value }">
              <span class="font-medium text-foreground">{{ formatCHF(value) }}</span>
            </template>
            <template #cell-retrocessionPaid="{ row }">
              <span
                v-if="row.retrocessionPaid"
                class="inline-flex items-center gap-1 h-6 px-2.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700"
                :title="row.retrocessionPaidAt ? `Remboursé le ${formatDate(row.retrocessionPaidAt)}` : 'Remboursé'"
              >
                ✅ Remboursé
              </span>
              <span v-else class="inline-flex items-center gap-1 h-6 px-2.5 rounded-full text-[11px] font-medium bg-amber-50 text-amber-700">
                À rembourser
              </span>
            </template>
            <template #cell-actions="{ row }">
              <div class="flex items-center justify-end gap-1.5">
                <button
                  v-if="!row.retrocessionPaid"
                  class="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium transition-colors shadow-sm"
                  @click="openRetroPayment([row])"
                >
                  <CreditCard class="w-3.5 h-3.5" />
                  <span>Rembourser</span>
                </button>
                <button
                  v-else-if="row.retrocessionReceiptId"
                  class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-border bg-card hover:bg-black/[0.03] text-xs font-medium text-foreground transition-colors"
                  title="Voir la quittance de remboursement"
                  @click="previewRetroReceipt(row.retrocessionReceiptId)"
                >
                  <FileText class="w-3.5 h-3.5 text-muted-foreground" />
                  <span>Quittance</span>
                </button>
                <span v-else class="text-muted-foreground/50 text-[12px]">—</span>
              </div>
            </template>
          </DataTable>
        </template>
        <div v-else class="text-muted-foreground text-sm py-10 text-center bg-card rounded-xl border border-border/60">
          Aucun article vendu pour cette cliente.
        </div>

        <!-- Section articles restitués -->
        <div v-if="returnedArticles.length" class="mt-6">
          <h3 class="text-sm font-semibold text-foreground mb-3 flex items-center gap-2">
            Articles restitués
            <span class="text-muted-foreground/60 font-normal">({{ returnedArticles.length }})</span>
          </h3>
          <div class="bg-card rounded-xl border border-border/60 shadow-sm divide-y divide-border/50">
            <div v-for="a in returnedArticles" :key="a._id" class="flex items-center justify-between px-4 py-3">
              <div class="min-w-0">
                <p class="text-[13px] font-medium text-foreground truncate">{{ a.brand }} · {{ a.type }}</p>
                <p class="text-[11px] text-muted-foreground">{{ a.description || a.barcode }}</p>
              </div>
              <span class="inline-flex items-center h-6 px-2.5 rounded-full text-[11px] font-medium bg-black/5 text-muted-foreground shrink-0">
                Restitué à la cliente
              </span>
            </div>
          </div>
        </div>
      </div>
      <div v-else-if="activeTab === 'receipts'">
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div 
            v-for="receipt in receipts" 
            :key="receipt._id" 
            class="bg-card border border-border/60 rounded-xl p-4 shadow-sm cursor-pointer hover:border-foreground/30 hover:shadow-md transition-all"
            @click="selectedReceipt = receipt; receiptModalOpen = true"
          >
            <div class="flex justify-between items-start mb-2">
              <span class="font-mono text-sm font-semibold">{{ receipt.referenceNumber }}</span>
              <span class="text-xs font-medium px-2 py-1 rounded-full" :class="receipt.type === 'deposit' ? 'bg-blue-50 text-blue-700' : 'bg-orange-50 text-orange-700'">
                {{ receipt.type === 'deposit' ? 'Dépôt' : 'Restitution' }}
              </span>
            </div>
            <p class="text-xs text-muted-foreground mb-3">{{ formatDate(receipt.createdAt) }}</p>
            <div class="text-sm mb-3">
              <span class="font-medium">{{ receipt.articleIds.length }}</span> article(s)
            </div>
            <div class="mt-2 pt-2 border-t border-border/60">
              <img v-if="receipt.signatureData.startsWith('data:')" :src="receipt.signatureData" class="h-10 object-contain mix-blend-multiply" />
              <div v-else class="text-[10px] text-muted-foreground italic h-10 flex items-center">{{ receipt.signatureData }}</div>
            </div>
          </div>
          <div v-if="!receipts.length" class="col-span-full text-center py-10 text-muted-foreground text-sm border border-dashed border-border/60 rounded-xl">
            Aucun bon généré.
          </div>
        </div>
      </div>

      <!-- Onglet Documents -->
      <div v-else-if="activeTab === 'documents'">
        <div class="flex items-center justify-end gap-2 mb-4">
          <button
            class="inline-flex items-center gap-2 h-9 px-3 rounded-lg text-[13px] font-medium border border-border bg-card hover:bg-black/[0.03] transition-colors disabled:opacity-60"
            @click="handleSendProfileEmail"
            :disabled="isSendingProfileEmail"
            title="Envoyer la fiche déposante complète par email à la cliente"
          >
            <Mail class="w-4 h-4" :stroke-width="1.75" />
            {{ isSendingProfileEmail ? 'Envoi en cours…' : 'Envoyer la fiche par email' }}
          </button>

          <button
            class="inline-flex items-center gap-2 h-9 px-3 rounded-lg text-[13px] font-medium border border-border bg-card hover:bg-black/[0.03] transition-colors disabled:opacity-60"
            @click="openClientProfilePreview"
            :disabled="isGeneratingPdf"
          >
            <FileText class="w-4 h-4" :stroke-width="1.75" />
            {{ isGeneratingPdf ? 'Génération…' : 'Générer la fiche de dépôt' }}
          </button>
        </div>

        <DataTable
          :columns="documentColumns"
          :rows="documents"
          row-key="_id"
          empty-text="Aucun document généré."
        >
          <template #cell-type="{ row }">
            <span class="inline-flex items-center gap-2 font-medium text-foreground">
              <FileText class="w-4 h-4 text-muted-foreground shrink-0" :stroke-width="1.75" />
              {{ documentTypeLabel(row.type) }}
            </span>
          </template>
          <template #cell-referenceNumber="{ value }">
            <span class="font-mono text-[12px] text-foreground">{{ value }}</span>
          </template>
          <template #cell-createdAt="{ value }">
            <span class="text-muted-foreground">{{ formatDate(value) }}</span>
          </template>
          <template #cell-sentByEmail="{ row }">
            <span
              v-if="row.sentByEmail"
              class="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700"
              :title="row.sentAt ? `Envoyé le ${formatDate(row.sentAt)}` : 'Envoyé'"
            >
              <Mail class="w-3.5 h-3.5" :stroke-width="2" /> Envoyé
            </span>
            <span
              v-else
              class="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-[11px] font-medium bg-black/5 text-muted-foreground"
            >
              <Mail class="w-3.5 h-3.5" :stroke-width="2" /> Non envoyé
            </span>
          </template>
          <template #cell-actions="{ row }">
            <div class="flex items-center justify-end gap-1">
              <button
                class="p-1.5 rounded-md text-muted-foreground/70 hover:bg-black/5 hover:text-foreground transition-colors"
                title="Aperçu"
                aria-label="Aperçu"
                @click="previewDocument(row)"
              >
                <Eye class="w-4 h-4" :stroke-width="1.75" />
              </button>
              <button
                class="p-1.5 rounded-md text-muted-foreground/70 hover:bg-black/5 hover:text-foreground transition-colors"
                title="Télécharger"
                aria-label="Télécharger"
                @click="downloadDocument(row)"
              >
                <Download class="w-4 h-4" :stroke-width="1.75" />
              </button>
              <button
                class="p-1.5 rounded-md text-muted-foreground/70 hover:bg-black/5 hover:text-foreground transition-colors disabled:opacity-50"
                :title="row.sentByEmail ? 'Renvoyer par email' : 'Envoyer par email'"
                aria-label="Envoyer par email"
                :disabled="sendingEmailDocId === row._id"
                @click="handleSendDocumentEmail(row)"
              >
                <Mail class="w-4 h-4" :stroke-width="1.75" :class="{ 'animate-pulse text-primary': sendingEmailDocId === row._id }" />
              </button>
            </div>
          </template>
        </DataTable>
      </div>

      <ClientFormModal v-model:open="formOpen" :client="client" @saved="onSaved" />

      <QrSignatureModal
        :is-open="signatureModalOpen"
        :signature-type="signatureType"
        @close="signatureModalOpen = false"
        @signed="handleSignatureReceived"
      />

      <ReceiptModal
        v-model:open="receiptModalOpen"
        :receipt="selectedReceipt"
        :client="client"
      />

      <RetrocessionPaymentModal
        v-model:open="retroPaymentModalOpen"
        :client="client"
        :articles="retroArticlesToPay"
        @success="handleRetroPaymentSuccess"
      />

      <PdfPreviewModal
        :open="pdfPreviewOpen"
        :blob-url="pdfBlobUrl"
        :file-name="pdfFileName"
        :title="pdfPreviewTitle"
        @update:open="(v: boolean) => { if (!v) onPreviewClose(); }"
      >
        <template v-if="previewEmailDoc" #actions>
          <button
            class="inline-flex items-center gap-2 h-9 px-3 rounded-lg text-[13px] font-medium border border-border bg-card hover:bg-black/[0.03] transition-colors disabled:opacity-60"
            :disabled="sendingEmailDocId === previewEmailDoc._id"
            @click="sendPreviewByEmail"
          >
            <Check v-if="previewEmailDoc.sentByEmail" class="w-4 h-4 text-emerald-700" :stroke-width="2" />
            <Mail v-else class="w-4 h-4" :stroke-width="1.75" />
            {{ sendingEmailDocId === previewEmailDoc._id ? 'Envoi…' : previewEmailDoc.sentByEmail ? 'Envoyée par email' : 'Envoyer par email' }}
          </button>
        </template>
      </PdfPreviewModal>
    </template>

    <DigitalizationModal
      :open="digitalizationModalOpen"
      :client-id="clientId"
      @update:open="digitalizationModalOpen = $event"
      @success="load"
    />
    <BarcodePreviewModal 
      :is-open="isBarcodeModalOpen" 
      :barcode="selectedBarcode" 
      :article="selectedArticleForBarcode"
      @close="isBarcodeModalOpen = false" 
    />
    <ArticleFormModal
      :is-open="isEditArticleModalOpen"
      :article-to-edit="articleToEdit"
      @close="isEditArticleModalOpen = false; articleToEdit = null"
      @saved="onArticleEdited"
    />
  </div>
</template>

