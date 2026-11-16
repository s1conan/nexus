/* eslint-disable @typescript-eslint/no-explicit-any */
"use client"

import { useState, useEffect, useMemo, useCallback, useRef } from "react"
import { useDictionary } from "@/components/dictionary-provider"
import { SITE_CONFIG } from "@/lib/site-content"
import { useAuth } from "@/components/auth-provider"
import { createClient } from "@/lib/supabase"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Plus,
  Search,
  Pencil,
  Save,
  X,
  Trash2,
  ChevronDown,
  Receipt,
  AlertCircle,
  RefreshCw,
  Printer,
  Send,
  FileEdit,
  AlertTriangle,
  CheckCircle2,
  Info,
  Truck,
  Loader2,
} from "lucide-react"
import { Input } from "@/components/ui/input"
import { SummaryCard } from "@/components/summary-card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuPortal,
} from "@/components/ui/dropdown-menu"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
  DialogDescription,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { cn, constructMultiWordSearch, readJsonResponse } from "@/lib/utils"
import { calculateInvoiceAmounts } from "@/lib/invoice-calc"
import { getStatusBadgeClass } from "@/lib/status-styles"
import { SectionLoader } from "@/components/section-loader"
import { Skeleton } from "@/components/ui/skeleton"
import { notify } from "@/lib/notifications"
import { aiTranslate } from "@/lib/ai-translate"
import { LiveSearch } from "@/components/live-search"
import { format } from "date-fns"
import { ButtonLoader } from "@/components/button-loader"
import { RichTextEditor } from "@/components/rich-text-editor"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { NumberInput } from "@/components/number-input"
import { DeleteConfirmationDialog } from "@/components/confirmation-dialog"
import { Switch } from "@/components/ui/switch"
import { usePersistedState } from "@/hooks/use-persisted-state"
import { useTableData } from "@/hooks/use-table-data"
import { SortDialog } from "@/components/sort-dialog"
import dynamic from "next/dynamic"

const Gallery = dynamic(() => import("@/components/Gallery"), { ssr: false })
import {
  generateStandardInvoicePDF,
  generateStandardDeliveryOrderPDF,
} from "@/lib/pdf-generator"

const INITIAL_ISSUE_DATE = format(new Date(), "yyyy-MM-dd")
const INITIAL_DUE_DATE = format(
  new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
  "yyyy-MM-dd"
)

function calculateBilledQuantity(doInfo: any): number {
  if (!doInfo) return 0
  const qtySent = Number(doInfo.quantity) || 0
  const qtyReceived =
    doInfo.received_quantity !== null && doInfo.received_quantity !== undefined
      ? Number(doInfo.received_quantity)
      : null

  if (qtyReceived === null) {
    return qtySent
  }

  if (qtyReceived > qtySent) {
    return qtySent
  }

  const shrinkageLimitPercent = Number(doInfo.so?.shrinkage_tolerance) || 0
  const allowedShrinkage = qtySent * (shrinkageLimitPercent / 100)
  const actualShrinkage = qtySent - qtyReceived

  if (actualShrinkage > allowedShrinkage) {
    // Bill the received qty PLUS the tolerated shrinkage so the seller only
    // absorbs the loss beyond the tolerance (not the full shortage).
    return qtyReceived + allowedShrinkage
  }

  return qtySent
}

/**
 * Recomputes the invoice amounts from the row's joined DO/SO data using the
 * same quotation workflow as the PDF (base - discount + shrinkage tolerance
 * + delivery; only PPN includes the delivery fee in its base). Used so the
 * list table always matches the dialog/PDF even when the saved total_amount
 * is stale.
 */
function calculateInvoiceTotals(inv: any): {
  subtotal: number
  taxTotal: number
  grandTotal: number
} {
  const soInfo = Array.isArray(inv?.po) ? inv.po[0] || {} : inv?.po || {}
  const amounts = calculateInvoiceAmounts({
    quantity: Number(inv?.quantity) || 0,
    unitPrice: Number(soInfo?.unit_price) || 0,
    deliveryPricePerLitre:
      Number(
        inv?.details?.delivery_price_per_litre ??
          soInfo?.delivery_price_per_litre
      ) || 0,
    discountPercent: Number(soInfo?.discount) || 0,
    shrinkageTolerance: Number(soInfo?.shrinkage_tolerance) || 0,
    shrinkageInPrice: Boolean(soInfo?.shrinkage_in_price),
    // The invoice's own saved flags win over the SO so this list column
    // matches the dialog and the PDF.
    deliveryTaxable: inv?.delivery_taxable ?? soInfo?.delivery_taxable ?? false,
    deliveryInclusive: Boolean(inv?.details?.delivery_inclusive),
    taxInclusive: inv?.tax_inclusive ?? false,
    taxDetails: Array.isArray(inv?.tax_details) ? inv.tax_details : [],
  })
  return {
    subtotal: amounts.subtotal,
    taxTotal: amounts.taxTotal,
    grandTotal: amounts.grandTotal,
  }
}

/**
 * Builds DO rows for a DO-backed invoice from the SO's embedded deliveries.
 * The list query embeds every DO of the invoice's SO, so the invoice's own
 * `do_ids` can be resolved — status included — without a second request.
 * Returns null when the embed is unavailable or incomplete so the caller can
 * fall back to a fetch.
 */
function buildDosFromSo(item: any, doIds: string[]) {
  const joined = Array.isArray(item?.po?.delivery_orders)
    ? item.po.delivery_orders
    : null
  if (joined === null) return null
  const byId = new Map<string, any>(joined.map((d: any) => [d.id, d]))
  const rows = doIds
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((d: any) => ({
      ...d,
      so: item.po,
      so_id: item.po?.id || item.so_id || "",
      company: item.company,
    }))
  if (rows.length !== doIds.length) return null
  return rows.sort((a: any, b: any) =>
    String(a.do_number).localeCompare(String(b.do_number), undefined, {
      numeric: true,
    })
  )
}

export default function InvoicePage() {
  const { dict } = useDictionary()
  const { hasPermission, loading: authLoading } = useAuth()
  const supabase = createClient()

  const [updatedRowId, setUpdatedRowId] = useState<string | null>(null)
  const [availableBanks, setAvailableBanks] = useState<any[]>([])
  const [companyInfo, setCompanyInfo] = useState<any>(null)
  const [globalTaxes, setGlobalTaxes] = useState<any[]>([])
  const [previewDoc, setPreviewDoc] = useState<any>(null)
  const [isSaving, setIsSaving] = useState(false)

  // Dialog State
  const [isOpen, setIsOpen] = usePersistedState("invoice_dialog_open", false)
  const [editingItem, setEditingItem] = usePersistedState<any>(
    "invoice_editing_data",
    null
  )
  const [viewOnly, setViewOnly] = useState(false)

  // Filter State
  const [statusFilter, setStatusFilter] = usePersistedState(
    "invoice_status_filter",
    "all"
  )

  // Delete Confirmation
  const [deleteConfirm, setDeleteConfirm] = useState<{
    id: string
    name: string
  } | null>(null)

  // Status colors come from the shared sRGB tokens (lib/status-styles.ts) so
  // every Transaction page renders the same status the same way.
  const statusAbbrev: Record<string, string> = {
    Default: "D",
    Draft: "D",
    Sent: "S",
    Shipped: "S",
    Delivered: "✓",
    Invoiced: "I",
    Cancelled: "X",
    Approved: "A",
    Rejected: "R",
    Partial: "P",
    Fulfilled: "✓",
  }

  // 1-char status badges for the DO/SO pickers
  const statusBadge = (status: string | undefined) => (
    <span
      title={status || "-"}
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-full border text-[9px] leading-none font-bold",
        getStatusBadgeClass(status)
      )}
    >
      {status ? (statusAbbrev[status] ?? "?") : "?"}
    </span>
  )

  // Form State
  const [formData, setFormData] = usePersistedState("invoice_form_data_v3", {
    invoice_number: "",
    company_id: "",
    do_ids: [] as string[],
    so_id: "",
    address: "",
    issue_date: INITIAL_ISSUE_DATE,
    due_date: INITIAL_DUE_DATE,
    payment_days: 14,
    subtotal: 0,
    quantity: 0,
    status: "Draft",
    note: "",
    is_note_enabled: true,
    tax_details: [] as any[],
    bank_accounts: [] as any[],
    delivery_taxable: false,
    tax_inclusive: false,
    delivery_price_per_litre: 0,
    delivery_inclusive: false,
  })

  const [selectedCompanyInfo, setSelectedCompanyInfo] = useState<any>(null)
  const [sourceMode, setSourceMode] = useState<"do" | "so">("do")
  const [selectedDOs, setSelectedDOs] = useState<any[]>([])
  const [selectedSOInfo, setSelectedSOInfo] = useState<any>(null)
  const [soDOs, setSoDOs] = useState<any[]>([])
  const [soDOsLoading, setSoDOsLoading] = useState(false)
  // Guards against an older delivery fetch resolving after a newer open.
  const soDosRequestRef = useRef(0)
  const [doSearchValue, setDoSearchValue] = useState("")

  const companyAddresses = useMemo(() => {
    if (!selectedCompanyInfo?.details?.addresses) return []
    return selectedCompanyInfo.details.addresses as {
      label: string
      address: string
    }[]
  }, [selectedCompanyInfo])

  // Permission Checks
  const canView = hasPermission("invoice", "view")
  const canInsert = hasPermission("invoice", "insert")
  const canEdit = hasPermission("invoice", "edit")
  const canDelete = hasPermission("invoice", "delete")
  const canPrint =
    hasPermission("invoice", "print") || hasPermission("invoice", "view") // Default print to view/print

  // Tax parameters are editable only for users who may edit, and only while the
  // dialog is in edit mode (`viewOnly` covers Paid/Partial + read-only opens).
  const canToggleTaxes = canEdit && !viewOnly
  // The delivery switches only make sense with a usable delivery fee: the
  // NumberInput emits 0 when the field is cleared and can emit a negative
  // value, both of which would make them meaningless no-ops.
  const deliveryRateValue = Number(formData.delivery_price_per_litre)
  const hasValidDeliveryFee =
    Number.isFinite(deliveryRateValue) && deliveryRateValue > 0

  // Helper to resolve overdue status dynamically
  const getInvoiceStatus = useCallback((inv: any) => {
    if (inv.status === "Paid") return "Paid"
    if (inv.status === "Cancelled") return "Cancelled"
    if (inv.status === "Draft") return "Draft"
    const todayStr = format(new Date(), "yyyy-MM-dd")
    if (inv.due_date < todayStr) return "Overdue"
    return inv.status
  }, [])

  // Calculations
  const totals = useMemo(() => {
    const subtotal = formData.subtotal || 0
    const taxTotal = formData.tax_details.reduce(
      (sum: number, t: any) =>
        sum + (t.enabled ? (subtotal * (Number(t.rate) || 0)) / 100 : 0),
      0
    )
    const grandTotal = subtotal + taxTotal
    return { subtotal, taxTotal, grandTotal }
  }, [formData])

  const invoiceCalc = useMemo(() => {
    let soInfo: any = null
    let totalQty = 0

    if (sourceMode === "so") {
      soInfo = selectedSOInfo
      // Bill what was actually SENT, not the full SO order. Each DO follows
      // the shrinkage rule (within tolerance -> full sent qty, beyond ->
      // received qty). Fall back to the SO qty when no DO exists yet.
      const billedFromDos = soDOs.reduce(
        (sum: number, d: any) =>
          sum + calculateBilledQuantity({ ...d, so: selectedSOInfo }),
        0
      )
      totalQty =
        billedFromDos > 0
          ? billedFromDos
          : Number(selectedSOInfo?.quantity) || 0
    } else {
      if (selectedDOs.length === 0) return null
      soInfo = selectedDOs[0].so
      totalQty = selectedDOs.reduce(
        (sum: number, d: any) => sum + calculateBilledQuantity(d),
        0
      )
    }

    if (!soInfo) return null

    const amounts = calculateInvoiceAmounts({
      quantity: totalQty,
      unitPrice: Number(soInfo.unit_price) || 0,
      deliveryPricePerLitre: Number(formData.delivery_price_per_litre) || 0,
      discountPercent: Number(soInfo.discount) || 0,
      shrinkageTolerance: Number(soInfo.shrinkage_tolerance) || 0,
      shrinkageInPrice: Boolean(soInfo.shrinkage_in_price),
      deliveryTaxable: Boolean(formData.delivery_taxable),
      deliveryInclusive: Boolean(formData.delivery_inclusive),
      taxInclusive: Boolean(formData.tax_inclusive),
      taxDetails: formData.tax_details || [],
    })

    return { soInfo, totalQty, ...amounts }
  }, [
    sourceMode,
    selectedDOs,
    selectedSOInfo,
    soDOs,
    formData.tax_details,
    formData.delivery_taxable,
    formData.delivery_inclusive,
    formData.delivery_price_per_litre,
    formData.tax_inclusive,
  ])

  // Per-DO delivery/billing snapshot for the summary lists. `so` may be joined
  // on the DO (DO mode) or come from the selected SO (SO mode).
  const getDoBilling = (d: any) => {
    const sent = Number(d?.quantity) || 0
    const hasReceived =
      d?.received_quantity !== null && d?.received_quantity !== undefined
    const received = hasReceived ? Number(d.received_quantity) : null
    const tolerancePct =
      Number(
        d?.so?.shrinkage_tolerance ?? invoiceCalc?.soInfo?.shrinkage_tolerance
      ) || 0
    const allowed = sent * (tolerancePct / 100)
    const shortfall = received !== null ? sent - received : 0
    const withinTolerance =
      received !== null && shortfall > 0 && shortfall <= allowed
    const beyondTolerance = received !== null && shortfall > allowed
    return {
      sent,
      received,
      hasReceived,
      allowed,
      shortfall,
      withinTolerance,
      beyondTolerance,
    }
  }

  // Settings (banks + company info + global taxes) — mount only
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const [bRes, sRes, tRes] = await Promise.all([
        supabase
          .from("app_settings")
          .select("value")
          .eq("category", "company")
          .eq("name", "bank")
          .maybeSingle(),
        supabase.from("app_settings").select("*").eq("category", "company"),
        supabase.from("app_settings").select("*").eq("category", "tax"),
      ])
      if (cancelled) return
      setAvailableBanks((bRes.data?.value as any[]) || [])
      if (sRes.data) {
        const info: any = {}
        sRes.data.forEach((r: any) => {
          info[r.name] = r.value
        })
        setCompanyInfo(info)
      }
      setGlobalTaxes(tRes.data || [])
    })()
    return () => {
      cancelled = true
    }
  }, [supabase])

  /**
   * Merges a document's tax list (inherited from the SO on a new invoice, or
   * the invoice's saved list when re-opening) with the current global tax
   * settings, so every configured tax is toggleable in the dialog.
   *
   * - Taxes present in both keep the document's locked rate + enabled state
   *   (the blueprint's "read-only locked rates" rule).
   * - Global taxes the document lacks are added switched OFF.
   * - Custom taxes no longer in globals are preserved as-is.
   * Falls back to the document's own list when no global taxes are loaded.
   */
  const buildTaxList = (sourceTaxes: any[]) => {
    const saved = Array.isArray(sourceTaxes) ? sourceTaxes : []
    const merged = globalTaxes.map((gt: any) => {
      const existing = saved.find((st: any) => st.name === gt.name)
      if (existing)
        return { ...gt, rate: existing.rate, enabled: existing.enabled }
      return { ...gt, rate: Number(gt.value) || 0, enabled: false }
    })
    saved.forEach((st: any) => {
      if (!merged.find((mt: any) => mt.name === st.name)) merged.push({ ...st })
    })
    return merged
  }

  const sortColumns = [
    { label: dict.LABEL_CREATED_AT || "Created Date", value: "created_at" },
    {
      label: dict.LABEL_INVOICE_NUMBER || "Invoice Number",
      value: "invoice_number",
    },
    { label: dict.LABEL_COMPANY_NAME || "Company Name", value: "company.name" },
    { label: dict.LABEL_ISSUE_DATE || "Issue Date", value: "issue_date" },
    { label: dict.LABEL_DUE_DATE || "Due Date", value: "due_date" },
    { label: dict.LABEL_GRAND_TOTAL || "Total Amount", value: "total_amount" },
    { label: dict.LABEL_STATUS || "Status", value: "status" },
  ]

  const {
    rows: invoices,
    isLoading,
    isFetching,
    isLoadingMore,
    hasMore,
    refresh,
    searchQuery,
    setSearchQuery,
    sortLevels,
    setSortLevels,
    stats,
    containerRef,
    sentinelRef,
  } = useTableData({
    table: "invoices",
    select:
      "*, company:companies(id, name, nickname, details), po:sales_orders(id, so_number, po_number, so_date, quantity, unit_price, delivery_price_per_litre, discount, tax_details, shrinkage_tolerance, shrinkage_in_price, delivery_taxable, delivery_orders:delivery_orders(id, do_number, quantity, received_quantity, status), product:products(id, name, sku))",
    searchColumns: ["invoice_number"],
    relatedSearches: [
      { table: "companies", columns: ["name"], matchColumn: "company_id" },
      { table: "sales_orders", columns: ["so_number"], matchColumn: "so_id" },
    ],
    filters: statusFilter,
    applyFilters: (q) =>
      statusFilter !== "all" ? q.eq("status", statusFilter) : q,
    sortColumns,
    defaultSort: [{ id: "1", column: "created_at", direction: "desc" }],
    sortPersistKey: "invoice_sort",
    persistKey: "invoice_search",
    pageSize: 50,
    // Counts only — fire on mount + refresh(), never per keystroke.
    statsFetcher: async () => {
      const todayStr = format(new Date(), "yyyy-MM-dd")
      const [
        { count: draftCount },
        { count: sentCount },
        { count: overdueCount },
        { count: paidCount },
      ] = await Promise.all([
        supabase
          .from("invoices")
          .select("*", { count: "exact", head: true })
          .eq("status", "Draft"),
        supabase
          .from("invoices")
          .select("*", { count: "exact", head: true })
          .in("status", ["Sent", "Partial"])
          .gte("due_date", todayStr),
        supabase
          .from("invoices")
          .select("*", { count: "exact", head: true })
          .in("status", ["Sent", "Partial"])
          .lt("due_date", todayStr),
        supabase
          .from("invoices")
          .select("*", { count: "exact", head: true })
          .eq("status", "Paid"),
      ])
      return {
        draft: draftCount || 0,
        sent: sentCount || 0,
        overdue: overdueCount || 0,
        paid: paidCount || 0,
      }
    },
  })

  const fetchSODOs = useCallback(
    (soId: string) => {
      const requestId = ++soDosRequestRef.current
      setSoDOsLoading(true)
      supabase
        .from("delivery_orders")
        .select("id, do_number, quantity, received_quantity, status, so_id")
        .eq("so_id", soId)
        .order("do_number", { ascending: true })
        .then(({ data }: { data: any }) => {
          if (requestId !== soDosRequestRef.current) return
          setSoDOs(data || [])
          setSoDOsLoading(false)
        })
    },
    [supabase]
  )

  // Deliveries belonging to a Sales Order — used for SO-mode invoicing.
  const resolveSoDoRefs = useCallback(
    async (soId: string) => {
      const { data, error } = await supabase
        .from("delivery_orders")
        .select("id, do_number, quantity, received_quantity, status")
        .eq("so_id", soId)
        .order("do_number", { ascending: true })
      return { refs: (data || []) as any[], error }
    },
    [supabase]
  )

  /**
   * DOs already covered by another issued invoice for the same SO. An SO-mode
   * invoice (empty `do_ids`) covers every DO of its SO, so it counts as a
   * blanket cover. Draft invoices are ignored: only Sent/Partial/Paid have
   * claimed their deliveries as invoiced. Returns `null` when the whole SO is
   * covered.
   */
  const getOtherInvoiceCoveredDoIds = useCallback(
    async (soId: string, excludeInvoiceId?: string) => {
      if (!soId) return new Set<string>()
      let query = supabase
        .from("invoices")
        .select("id, do_ids")
        .eq("so_id", soId)
        .in("status", ["Sent", "Partial", "Paid"])
      if (excludeInvoiceId) query = query.neq("id", excludeInvoiceId)
      const { data } = await query
      const covered = new Set<string>()
      let coversWholeSo = false
      ;(data || []).forEach((inv: any) => {
        const ids = Array.isArray(inv.do_ids) ? inv.do_ids : []
        if (ids.length === 0) coversWholeSo = true
        ids.forEach((doId: string) => covered.add(doId))
      })
      return coversWholeSo ? null : covered
    },
    [supabase]
  )

  /**
   * Reconciles which DOs this invoice holds as "Invoiced": reverts the ones it
   * no longer covers (unless another issued invoice still covers them) and
   * marks every covered DO that is still Shipped/Delivered, so an
   * already-invoiced or cancelled DO is never overridden. Draft invoices have
   * not been issued, so they never claim deliveries.
   */
  const syncDeliveryStatuses = useCallback(
    async ({
      soId,
      prevDoIds,
      nextDoIds,
      cancelled,
      invoiceStatus,
      excludeInvoiceId,
    }: {
      soId?: string
      prevDoIds: string[]
      nextDoIds: string[]
      cancelled?: boolean
      invoiceStatus?: string
      excludeInvoiceId?: string
    }) => {
      const errors: string[] = []
      const prev = new Set(prevDoIds)
      const next = new Set(cancelled ? [] : nextDoIds)
      // Marking is status-driven, not diff-driven: every covered DO that is
      // still Shipped/Delivered becomes Invoiced. This also repairs legacy
      // SO-mode invoices that were saved before they tracked their DOs.
      // A Draft invoice is not issued yet, so it leaves deliveries untouched.
      const toInvoice =
        cancelled || invoiceStatus === "Draft" ? [] : nextDoIds
      const toRevert = [...prev].filter((id) => !next.has(id))

      if (toRevert.length > 0) {
        const covered = await getOtherInvoiceCoveredDoIds(
          soId || "",
          excludeInvoiceId
        )
        const revertIds =
          covered === null ? [] : toRevert.filter((id) => !covered.has(id))
        if (revertIds.length > 0) {
          const { error } = await supabase
            .from("delivery_orders")
            .update({ status: "Delivered" })
            .in("id", revertIds)
            .eq("status", "Invoiced")
          if (error) errors.push(error.message)
        }
      }

      if (toInvoice.length > 0) {
        const { error } = await supabase
          .from("delivery_orders")
          .update({ status: "Invoiced" })
          .in("id", toInvoice)
          .in("status", ["Shipped", "Delivered"])
        if (error) errors.push(error.message)
      }

      return errors
    },
    [supabase, getOtherInvoiceCoveredDoIds]
  )

  const handleAddDO = (item: any) => {
    if (!item) return
    // DOs without an SO cannot be invoiced — block selection
    if (!item.so) {
      notify.error(dict.MSG_VALIDATION_ERROR, dict.MSG_SO_REQUIRED_FOR_INVOICE)
      return
    }
    if (selectedDOs.some((d: any) => d.id === item.id)) return
    if (selectedDOs.length > 0) {
      const first = selectedDOs[0]
      if ((first.company?.id || "") !== (item.company?.id || "")) {
        notify.error(
          dict.MSG_VALIDATION_ERROR,
          dict.MSG_DO_SAME_COMPANY_REQUIRED
        )
        return
      }
      if (
        (first.so?.id || first.so_id || "") !==
        (item.so?.id || item.so_id || "")
      ) {
        notify.error(dict.MSG_VALIDATION_ERROR, dict.MSG_DO_SAME_SO_REQUIRED)
        return
      }
    } else {
      // First DO locks the company + SO and seeds pricing/tax from its SO
      const soTaxes = Array.isArray(item?.so?.tax_details)
        ? item.so.tax_details
        : []
      setFormData({
        ...formData,
        company_id: item.company?.id || "",
        so_id: item.so?.id || item.so_id || "",
        issue_date: item.do_date || formData.issue_date,
        tax_details: buildTaxList(soTaxes),
        delivery_taxable: item?.so?.delivery_taxable ?? false,
        tax_inclusive: false,
        delivery_price_per_litre:
          Number(item?.so?.delivery_price_per_litre) || 0,
        delivery_inclusive: false,
        address: "",
      })
      setSelectedCompanyInfo(item.company || null)
    }
    setSelectedDOs((prev) => [...prev, item])
    setDoSearchValue("")
  }

  const handleRemoveDO = (doId: string) => {
    const next = selectedDOs.filter((d: any) => d.id !== doId)
    setSelectedDOs(next)
    if (next.length === 0) {
      setFormData((prev) => ({
        ...prev,
        company_id: "",
        so_id: "",
        tax_details: [],
        delivery_taxable: false,
        tax_inclusive: false,
        delivery_price_per_litre: 0,
        delivery_inclusive: false,
        address: "",
        quantity: 0,
        subtotal: 0,
      }))
      setSelectedCompanyInfo(null)
    }
  }

  const handleSelectSO = (val: string, item: any) => {
    if (!item) {
      // Clear button — reset the SO selection
      setSelectedSOInfo(null)
      setSoDOs([])
      setFormData((prev) => ({
        ...prev,
        so_id: "",
        company_id: "",
        address: "",
        tax_details: [],
        delivery_taxable: false,
        tax_inclusive: false,
        delivery_price_per_litre: 0,
        delivery_inclusive: false,
        quantity: 0,
        subtotal: 0,
      }))
      setSelectedCompanyInfo(null)
      return
    }
    setSelectedSOInfo(item)
    setSelectedCompanyInfo(item.company || null)
    const soTaxes = Array.isArray(item?.tax_details) ? item.tax_details : []
    setFormData({
      ...formData,
      company_id: item.company?.id || "",
      so_id: item.id,
      issue_date: item.so_date || formData.issue_date,
      tax_details: buildTaxList(soTaxes),
      delivery_taxable: item?.delivery_taxable ?? false,
      tax_inclusive: false,
      delivery_price_per_litre: Number(item?.delivery_price_per_litre) || 0,
      delivery_inclusive: false,
      address: "",
      quantity: Number(item.quantity) || 0,
    })
    if (item.id) fetchSODOs(item.id)
  }

  const switchSourceMode = (mode: "do" | "so") => {
    if (viewOnly || mode === sourceMode) return
    setSourceMode(mode)
    setSelectedDOs([])
    setSelectedSOInfo(null)
    setSoDOs([])
    setDoSearchValue("")
    setFormData((prev) => ({
      ...prev,
      do_ids: [],
      so_id: "",
      company_id: "",
      address: "",
      tax_details: [],
      delivery_taxable: false,
      tax_inclusive: false,
      delivery_price_per_litre: 0,
      delivery_inclusive: false,
      quantity: 0,
      subtotal: 0,
    }))
    setSelectedCompanyInfo(null)
  }

  const handleOpenDialog = (item: any = null, isViewOnly = false) => {
    const shouldBeViewOnly =
      isViewOnly ||
      (item && (item.status === "Paid" || item.status === "Partial"))
    setViewOnly(shouldBeViewOnly)
    if (item) {
      setEditingItem(item)
      setSelectedCompanyInfo(item.company)
      setSelectedSOInfo(null)
      setSoDOs([])

      const itemDoIds = Array.isArray(item.do_ids) ? item.do_ids : []
      const mode: "do" | "so" = itemDoIds.length > 0 ? "do" : "so"
      setSourceMode(mode)

      const savedTaxes = Array.isArray(item.tax_details) ? item.tax_details : []
      const itemBankAccounts = Array.isArray(item.bank_accounts)
        ? item.bank_accounts
        : []
      const initialSelectedBanks = availableBanks.filter((availableBank) =>
        itemBankAccounts.some(
          (itemBank: any) =>
            itemBank.account_number === availableBank.account_number
        )
      )

      const pdDiff = Math.round(
        (new Date(item.due_date).getTime() -
          new Date(item.issue_date).getTime()) /
          (1000 * 60 * 60 * 24)
      )

      setFormData({
        invoice_number: item.invoice_number,
        company_id: item.company_id,
        do_ids: itemDoIds,
        so_id: item.so_id || "",
        address: item.address || "",
        issue_date: item.issue_date,
        due_date: item.due_date,
        payment_days: pdDiff > 0 ? pdDiff : 14,
        subtotal: item.subtotal,
        quantity: Number(item.quantity) || 0,
        status: item.status,
        note: item.note || "",
        is_note_enabled: item.is_note_enabled ?? true,
        tax_details: buildTaxList(savedTaxes),
        bank_accounts: initialSelectedBanks,
        delivery_taxable: item.delivery_taxable ?? false,
        tax_inclusive: item.tax_inclusive ?? false,
        delivery_price_per_litre: Number(
          item.details?.delivery_price_per_litre ??
            item.po?.delivery_price_per_litre ??
            0
        ),
        delivery_inclusive: Boolean(item.details?.delivery_inclusive),
      })

      if (mode === "do" && itemDoIds.length > 0) {
        // The SO embed already carries every DO of this invoice's SO (status
        // included), so resolve do_ids from it — no fetch, no skeleton pills.
        const joinedDos = buildDosFromSo(item, itemDoIds)
        if (joinedDos) {
          setSelectedDOs(joinedDos)
        } else {
          // Fallback: seed from the invoice's DO snapshot so the panel still
          // paints, then fetch to fill in statuses.
          const doRefs = Array.isArray(item.do_refs) ? item.do_refs : []
          if (doRefs.length > 0 && item.po) {
            setSelectedDOs(
              doRefs.map((ref: any) => ({
                id: ref.do_id,
                do_number: ref.do_number,
                quantity: ref.quantity,
                received_quantity: ref.received_quantity,
                so_id: item.po?.id || item.so_id,
                so: item.po,
                company: item.company,
              }))
            )
          } else {
            setSelectedDOs([])
          }
          supabase
            .from("delivery_orders")
            // Only the columns the dialog/summary read — company comes from the
            // invoice row, so it is not joined again here.
            .select(
              "id, do_number, quantity, received_quantity, status, so_id, so:sales_orders(id, so_number, quantity, unit_price, delivery_price_per_litre, discount, shrinkage_tolerance, shrinkage_in_price, product:products(id, name, sku))"
            )
            .in("id", itemDoIds)
            .order("do_number", { ascending: true })
            .then(({ data }: { data: any }) => {
              if (data && data.length > 0) {
                setSelectedDOs(
                  data.map((d: any) => ({ ...d, company: item.company }))
                )
                setSelectedCompanyInfo(item.company || null)
              }
            })
        }
      } else if (item.so_id) {
        setSelectedDOs([])
        // The list query embeds the SO's DOs, so the delivery panel can render
        // complete on the first frame (statuses included) with no fetch. Fall
        // back to the invoice's DO snapshot, then to a fetch.
        const joinedDos = Array.isArray(item.po?.delivery_orders)
          ? item.po.delivery_orders
          : null
        const doRefs = Array.isArray(item.do_refs) ? item.do_refs : []
        if (joinedDos !== null) {
          // Invalidate any delivery fetch still in flight from a prior open.
          soDosRequestRef.current++
          setSoDOs(joinedDos.map((d: any) => ({ ...d, so_id: item.so_id })))
          setSoDOsLoading(false)
        } else {
          setSoDOs(
            doRefs.map((ref: any) => ({
              id: ref.do_id,
              do_number: ref.do_number,
              quantity: ref.quantity,
              received_quantity: ref.received_quantity,
              so_id: item.so_id,
            }))
          )
          fetchSODOs(item.so_id)
        }
        // Preserve the invoice's stored billed quantity when re-opening
        // (falls back to the SO quantity for legacy rows without one)
        const soInfo = item.po
          ? {
              ...item.po,
              quantity: Number(item.quantity) || Number(item.po?.quantity) || 0,
            }
          : null
        setSelectedSOInfo(soInfo)
      } else {
        setSelectedDOs([])
      }
    } else {
      if (!canInsert) return
      setEditingItem(null)
      setSelectedCompanyInfo(null)
      setSelectedDOs([])
      setSelectedSOInfo(null)
      setSoDOs([])
      setSourceMode("do")
      setDoSearchValue("")

      setFormData({
        invoice_number: "",
        company_id: "",
        do_ids: [],
        so_id: "",
        address: "",
        issue_date: format(new Date(), "yyyy-MM-dd"),
        due_date: format(
          new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
          "yyyy-MM-dd"
        ),
        payment_days: 14,
        subtotal: 0,
        quantity: 0,
        status: "Draft",
        note: "",
        is_note_enabled: true,
        tax_details: [],
        bank_accounts: [],
        delivery_taxable: false,
        tax_inclusive: false,
        delivery_price_per_litre: 0,
        delivery_inclusive: false,
      })
    }
    setIsOpen(true)
  }

  const handleSave = async () => {
    if (sourceMode === "do" && selectedDOs.length === 0) {
      notify.error(dict.MSG_VALIDATION_ERROR, dict.MSG_SELECT_AT_LEAST_ONE_DO)
      return
    }
    if (sourceMode === "so" && !selectedSOInfo) {
      notify.error(dict.MSG_VALIDATION_ERROR, dict.MSG_SELECT_SO)
      return
    }
    if (!formData.address?.trim()) {
      notify.error(
        "Validation Error",
        "Please select a customer address before saving"
      )
      return
    }
    setIsSaving(true)
    try {
      // `delivery_price_per_litre` and `delivery_inclusive` are invoice-level
      // overrides persisted in `details` (the invoices table has no such
      // columns), so they must not be sent as columns.
      const {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        payment_days,
        delivery_price_per_litre,
        delivery_inclusive,
        ...cleanFormData
      } = formData
      const doIds = selectedDOs.map((d: any) => d.id)
      const soId =
        sourceMode === "so"
          ? selectedSOInfo?.id
          : selectedDOs[0]?.so?.id || selectedDOs[0]?.so_id || ""
      // Snapshot the original SO ordered qty so partial-delivery invoices can
      // be flagged later without depending on the linked SO row.
      const soQuantity =
        sourceMode === "so"
          ? Number(selectedSOInfo?.quantity) || 0
          : Number(selectedDOs[0]?.so?.quantity) || 0

      // Resolve the SO's deliveries once — reused for the do_refs snapshot and
      // for the invoice <-> DO status reconciliation.
      let soDoRefs: any[] = []
      let nextDoIds: string[] = doIds
      if (sourceMode === "so" && soId) {
        const { refs } = await resolveSoDoRefs(soId)
        soDoRefs = refs
        nextDoIds = refs
          .filter((r: any) => r.status !== "Cancelled")
          .map((r: any) => r.id)
      }

      const doRefs =
        sourceMode === "so"
          ? soDoRefs
              .filter((r: any) => r.status !== "Cancelled")
              .map((r: any) => ({
                do_id: r.id,
                do_number: r.do_number,
                quantity: Number(r.quantity) || 0,
                received_quantity:
                  r.received_quantity !== null &&
                  r.received_quantity !== undefined
                    ? Number(r.received_quantity)
                    : null,
              }))
          : selectedDOs.map((d: any) => ({
              do_id: d.id,
              do_number: d.do_number,
              quantity: Number(d.quantity) || 0,
              received_quantity:
                d.received_quantity !== null &&
                d.received_quantity !== undefined
                  ? Number(d.received_quantity)
                  : null,
            }))

      // Warn (but allow) when every delivery of the SO is already invoiced.
      if (!editingItem && sourceMode === "so" && soDoRefs.length > 0) {
        const hasOpenDo = soDoRefs.some(
          (r: any) => r.status === "Shipped" || r.status === "Delivered"
        )
        if (!hasOpenDo) {
          notify.warning(
            "Deliveries already invoiced",
            "Every Delivery Order for this Sales Order is already invoiced. Saving will not mark any additional DOs."
          )
        }
      }

      // DOs this invoice covered before the save (empty when it was cancelled,
      // since cancelling releases them).
      let prevDoIds: string[] = []
      if (editingItem && editingItem.status !== "Cancelled") {
        const prevDo = Array.isArray(editingItem.do_ids)
          ? editingItem.do_ids
          : []
        const prevRefs = Array.isArray(editingItem.do_refs)
          ? editingItem.do_refs
          : []
        if (prevDo.length > 0) {
          prevDoIds = prevDo
        } else if (prevRefs.length > 0) {
          prevDoIds = prevRefs.map((r: any) => r.do_id).filter(Boolean)
        } else if (editingItem.so_id) {
          const { refs } = await resolveSoDoRefs(editingItem.so_id)
          prevDoIds = refs.map((r: any) => r.id)
        }
      }

      const payload = {
        ...cleanFormData,
        do_ids: doIds,
        do_refs: doRefs,
        so_id: soId,
        quantity: invoiceCalc ? invoiceCalc.totalQty : formData.quantity,
        so_quantity: soQuantity,
        subtotal: invoiceCalc ? invoiceCalc.subtotal : formData.subtotal,
        tax_amount: invoiceCalc ? invoiceCalc.taxTotal : totals.taxTotal,
        total_amount: invoiceCalc ? invoiceCalc.grandTotal : totals.grandTotal,
        details: {
          ...(editingItem?.details &&
          typeof editingItem.details === "object" &&
          !Array.isArray(editingItem.details)
            ? editingItem.details
            : {}),
          delivery_price_per_litre: Number(delivery_price_per_litre) || 0,
          delivery_inclusive: Boolean(delivery_inclusive),
        },
      }

      if (!editingItem && !payload.invoice_number) {
        const { data, error: rpcError } = await supabase.rpc(
          "generate_document_number",
          { p_doc_type: "invoice", p_company_id: payload.company_id || null }
        )
        if (rpcError) throw rpcError
        payload.invoice_number = data
      }

      if (editingItem) {
        const { error } = await supabase
          .from("invoices")
          .update(payload)
          .eq("id", editingItem.id)
        if (error) throw error
        // Keep the local row highlight; refresh() re-syncs relations.
        setUpdatedRowId(editingItem.id)
      } else {
        const { error } = await supabase.from("invoices").insert([payload])
        if (error) throw error
      }

      // Mark the DOs this invoice holds; release any it no longer covers.
      const doErrors = await syncDeliveryStatuses({
        soId: soId || editingItem?.so_id || "",
        prevDoIds,
        nextDoIds,
        cancelled: payload.status === "Cancelled",
        invoiceStatus: payload.status,
        excludeInvoiceId: editingItem?.id,
      })
      if (doErrors.length > 0) {
        notify.warning(
          "Delivery order status not fully updated",
          doErrors.join("; ")
        )
      }
      refresh()

      const docLabel = `[${payload.invoice_number || formData.invoice_number}]`
      if (editingItem) {
        notify.success(
          dict.MSG_UPDATE_SUCCESS.replace("%data%", docLabel),
          dict.MSG_SUCCESS_UPDATE_DESC.replace("%entity%", "invoice").replace(
            "%company%",
            `[${selectedCompanyInfo?.name || ""}]`
          ),
          undefined,
          true
        )
      } else {
        notify.success(
          dict.MSG_SAVE_SUCCESS.replace("%data%", docLabel),
          dict.MSG_SUCCESS_SAVE_DESC.replace("%entity%", "invoice").replace(
            "%company%",
            `[${selectedCompanyInfo?.name || ""}]`
          ),
          undefined,
          true
        )
      }
      setIsOpen(false)
    } catch (err: any) {
      const docLabel = `[${formData.invoice_number}]`
      notify.error(
        dict.MSG_SAVE_FAILED.replace("%data%", docLabel),
        err.message
      )
    } finally {
      setIsSaving(false)
    }
  }

  const handleDelete = async (id: string) => {
    const item = invoices.find((i) => i.id === id)
    if (!item) return
    setDeleteConfirm({ id: item.id, name: item.invoice_number })
  }

  const confirmDelete = async () => {
    if (!deleteConfirm) return
    const item = invoices.find((i) => i.id === deleteConfirm.id)
    const companyName = item?.company?.name || ""
    try {
      const { error } = await supabase
        .from("invoices")
        .delete()
        .eq("id", deleteConfirm.id)
      if (error) throw error

      // The invoice is already deleted, so the guard query naturally excludes
      // it; release every DO it held.
      const itemDoIds = Array.isArray(item?.do_ids) ? item.do_ids : []
      const itemDoRefs = Array.isArray(item?.do_refs) ? item.do_refs : []
      let coverage: string[] = itemDoIds
      if (coverage.length === 0) {
        if (itemDoRefs.length > 0) {
          coverage = itemDoRefs.map((r: any) => r.do_id).filter(Boolean)
        } else if (item?.so_id) {
          const { refs } = await resolveSoDoRefs(item.so_id)
          coverage = refs.map((r: any) => r.id)
        }
      }
      const doErrors = await syncDeliveryStatuses({
        soId: item?.so_id || "",
        prevDoIds: coverage,
        nextDoIds: [],
        cancelled: true,
        excludeInvoiceId: item?.id,
      })
      if (doErrors.length > 0) {
        notify.warning(
          "Delivery order status not fully updated",
          doErrors.join("; ")
        )
      }

      refresh()
      notify.deleted(
        dict.MSG_DELETE_SUCCESS.replace("%data%", `[${deleteConfirm.name}]`),
        dict.MSG_SUCCESS_DELETE_DESC.replace("%entity%", "invoice").replace(
          "%company%",
          `[${companyName}]`
        ),
        undefined,
        true
      )
    } catch (err: any) {
      notify.error(
        dict.MSG_SAVE_FAILED.replace("%data%", `[${deleteConfirm.name}]`),
        err.message
      )
    } finally {
      setDeleteConfirm(null)
    }
  }

  const updateStatus = async (id: string, status: string) => {
    const item = invoices.find((i) => i.id === id)
    if (!item) return
    const docLabel = `[${item.invoice_number}]`
    const oldStatus = item.status
    const companyName = item.company?.name || ""
    try {
      const { error } = await supabase
        .from("invoices")
        .update({ status })
        .eq("id", id)
      if (error) throw error

      // Coverage: linked do_ids, else the SO's DO snapshot, else its DOs.
      const itemDoIds = Array.isArray(item?.do_ids) ? item.do_ids : []
      const itemDoRefs = Array.isArray(item?.do_refs) ? item.do_refs : []
      let coverage: string[] = itemDoIds
      if (coverage.length === 0) {
        if (itemDoRefs.length > 0) {
          coverage = itemDoRefs.map((r: any) => r.do_id).filter(Boolean)
        } else if (item?.so_id) {
          const { refs } = await resolveSoDoRefs(item.so_id)
          coverage = refs.map((r: any) => r.id)
        }
      }
      const wasCancelled = oldStatus === "Cancelled"
      const nowCancelled = status === "Cancelled"
      const doErrors = await syncDeliveryStatuses({
        soId: item?.so_id || "",
        prevDoIds: wasCancelled ? [] : coverage,
        nextDoIds: nowCancelled ? [] : coverage,
        cancelled: nowCancelled,
        invoiceStatus: status,
        excludeInvoiceId: id,
      })
      if (doErrors.length > 0) {
        notify.warning(
          "Delivery order status not fully updated",
          doErrors.join("; ")
        )
      }

      setUpdatedRowId(id)
      refresh()
      notify.success(
        dict.MSG_QUOTATION_STATUS_UPDATED.replace("%data%", docLabel),
        dict.MSG_SUCCESS_STATUS_DESC.replace("%status%", `[${status}]`).replace(
          "%company%",
          `[${companyName}]`
        ),
        undefined,
        true
      )
    } catch (err: any) {
      notify.error(
        dict.MSG_UPDATE_FAILED.replace("%data%", docLabel),
        err.message
      )
    }
  }

  // Linked Due Date Logic
  const handleDueDateChange = (dateStr: string) => {
    const iDate = new Date(formData.issue_date)
    const dDate = new Date(dateStr)
    const diffTime = dDate.getTime() - iDate.getTime()
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))
    setFormData((prev) => ({
      ...prev,
      due_date: dateStr,
      payment_days: diffDays,
    }))
  }

  const handleDaysChange = (days: number) => {
    const iDate = new Date(formData.issue_date)
    const dDate = new Date(iDate.getTime() + days * 24 * 60 * 60 * 1000)
    setFormData((prev) => ({
      ...prev,
      payment_days: days,
      due_date: format(dDate, "yyyy-MM-dd"),
    }))
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    handleSave()
  }

  // Handle Print with Gallery preview.
  // Opens the preview immediately (with an internal loader) so the click
  // always registers, then hydrates the generated PDF once it is ready.
  const handlePrint = async (q: any) => {
    if (!companyInfo) {
      notify.error(dict.MSG_SAVE_FAILED, "Company information not loaded yet.")
      return
    }

    const contacts = q.company?.details?.contact_persons?.length
      ? q.company.details.contact_persons
      : [
          {
            name: q.company?.details?.contact_person || "-",
            email: q.company?.details?.email || q.company?.email || "",
          },
        ]

    setPreviewDoc({
      id: q.id,
      title: q.invoice_number,
      description: ` ${q.company?.name || "-"}`,
      images: [],
      pdf: "",
      generating: true,
      customerEmail: contacts[0]?.email || "",
      contacts: contacts,
      ccEmails: q.company?.details?.cc_emails || "",
      bccEmails: q.company?.details?.bcc_emails || "",
      raw: q,
    })

    try {
      const dataUri = await generateStandardInvoicePDF(companyInfo, q, {
        save: false,
        output: "datauri",
      })
      setPreviewDoc((prev: any) =>
        prev && prev.id === q.id
          ? { ...prev, pdf: dataUri, generating: false }
          : prev
      )
    } catch (err: any) {
      setPreviewDoc((prev: any) => (prev && prev.id === q.id ? null : prev))
      notify.error("Failed to generate PDF", err.message)
    }
  }

  const handleDownload = (doc: any) => {
    const link = document.createElement("a")
    link.href = doc.pdf
    const nickname = doc.raw?.company?.nickname || doc.raw?.company?.name || ""
    link.download = `INV - ${nickname} - ${doc.title}.pdf`
    link.click()
    notify.success(
      dict.MSG_PRINT_SUCCESS || "Print Successful",
      (dict.MSG_PRINT_SUCCESS_DESC || "Document %data% downloaded.").replace(
        "%data%",
        `[${doc.title}]`
      ),
      undefined,
      false
    )
  }

  const handleSendEmail = async (doc: any) => {
    try {
      const inv = doc.raw || doc
      const { data: ccData } = await supabase
        .from("app_settings")
        .select("value")
        .eq("category", "email")
        .eq("name", "cc_invoice")
        .single()
      const globalCcList = ccData?.value
        ? ccData.value
            .split(",")
            .map((email: string) => email.trim())
            .filter((e: string) => e !== "")
        : []
      const companyCcList = doc.ccEmails
        ? doc.ccEmails
            .split(",")
            .map((email: string) => email.trim())
            .filter((e: string) => e !== "")
        : []
      const ccList = [...new Set([...globalCcList, ...companyCcList])]

      const { data: bccData } = await supabase
        .from("app_settings")
        .select("value")
        .eq("category", "email")
        .eq("name", "bcc_invoice")
        .single()
      const globalBccList = bccData?.value
        ? bccData.value
            .split(",")
            .map((email: string) => email.trim())
            .filter((e: string) => e !== "")
        : []
      const companyBccList = doc.bccEmails
        ? doc.bccEmails
            .split(",")
            .map((email: string) => email.trim())
            .filter((e: string) => e !== "")
        : []
      const bccList = [...new Set([...globalBccList, ...companyBccList])]
      const pdfDataUri = await generateStandardInvoicePDF(companyInfo, inv, {
        save: false,
        output: "datauri",
      })
      if (!pdfDataUri) throw new Error("Failed to generate PDF for attachment.")
      const attachments = [
        {
          filename: `INV - ${inv.company?.nickname || inv.company?.name || ""} - ${doc.title}.pdf`,
          content: (pdfDataUri as string).split(",")[1],
        },
      ]

      // Attach Delivery Order PDF(s) when requested
      if (doc.includeDOPdfs) {
        const doRefs = Array.isArray(inv.do_refs) ? inv.do_refs : []
        let doIds = doRefs.map((r: any) => r.do_id).filter((id: any) => !!id)

        // For SO-direct invoices (no do_refs), resolve DOs via the Sales Order
        if (doIds.length === 0 && inv.so_id) {
          const { data: soDos } = await supabase
            .from("delivery_orders")
            .select("id")
            .eq("so_id", inv.so_id)
          doIds = (soDos || []).map((d: any) => d.id).filter((id: any) => !!id)
        }

        if (doIds.length > 0) {
          const { data: doRecords, error: doError } = await supabase
            .from("delivery_orders")
            .select(
              "*, company:companies!delivery_orders_company_id_fkey(id, name, nickname, details), supplier:companies!delivery_orders_supplier_id_fkey(id, name), transporter:companies!delivery_orders_transporter_id_fkey(id, name), po:sales_orders(id, so_number, po_number, quantity, so_date, delivery_address), product:products(id, sku, name), vehicle:vehicles(id, license_number)"
            )
            .in("id", doIds)
          if (doError) {
            notify.error("Failed to load Delivery Orders", doError.message)
          } else if (doRecords && doRecords.length > 0) {
            for (const doRecord of doRecords) {
              try {
                const doDataUri = await generateStandardDeliveryOrderPDF(
                  companyInfo,
                  doRecord,
                  { save: false, output: "datauri" }
                )
                if (doDataUri) {
                  attachments.push({
                    filename: `DO - ${doRecord.company?.nickname || doRecord.company?.name || ""} - ${doRecord.do_number}.pdf`,
                    content: (doDataUri as string).split(",")[1],
                  })
                }
              } catch (doPdfErr: any) {
                notify.error(
                  `Failed to generate DO ${doRecord.do_number} PDF`,
                  doPdfErr.message
                )
              }
            }
          }
        } else {
          notify.error(
            "No Delivery Order found",
            "No linked Delivery Order could be found for this invoice."
          )
        }
      }

      // Append any user-uploaded extra files (tax invoice, PO, scanned DO, etc.)
      if (Array.isArray(doc.extraFiles) && doc.extraFiles.length > 0) {
        for (const file of doc.extraFiles) {
          if (file?.filename && file?.content) {
            attachments.push({
              filename: file.filename,
              content: file.content,
            })
          }
        }
      }

      // Build email HTML
      // Use the name of the contact person whose email was selected
      const selectedContact = doc.contacts?.find(
        (c: any) => c.email && c.email === doc.customerEmail
      )
      const customerName =
        selectedContact?.name || inv.company?.name || "Valued Customer"
      const issueDateStr = inv.issue_date
        ? new Date(inv.issue_date).toLocaleDateString("en-GB", {
            day: "2-digit",
            month: "long",
            year: "numeric",
          })
        : "-"
      const dueDateStr = inv.due_date
        ? new Date(inv.due_date).toLocaleDateString("en-GB", {
            day: "2-digit",
            month: "long",
            year: "numeric",
          })
        : "-"
      const doRefs = Array.isArray(inv.do_refs) ? inv.do_refs : []
      const doNumber = doRefs.map((r: any) => r.do_number).join(", ") || "-"
      const soNumber = inv.po?.so_number || "-"
      const totalAmount = inv.total_amount || 0

      const emailHtml = `<div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 800px; margin: 0 auto; padding: 0; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; background: #ffffff;">
        <div style="background: #00955c; padding: 32px 40px; text-align: center;">
          <h1 style="color: #ffffff; font-size: 28px; margin: 0 0 4px 0; font-weight: 700; letter-spacing: -0.5px;">PT Anugerah Buana Sriwijaya</h1>
          <p style="color: rgba(255,255,255,0.9); font-size: 14px; margin: 0;">Industrial Fuel Distributor</p>
        </div>
        <div style="background: #f8fafc; padding: 20px 40px; border-bottom: 1px solid #e2e8f0; text-align: center;">
          <span style="display: inline-block; background: #00955c; color: white; padding: 8px 24px; border-radius: 20px; font-size: 14px; font-weight: 600; letter-spacing: 0.5px;">INVOICE</span>
        </div>
        <div style="padding: 40px;">
          <p style="color: #1e293b; font-size: 16px; line-height: 1.6; margin: 0 0 24px 0;">Dear <strong style="color: #00955c;">${customerName}</strong>,</p>
          <p style="color: #475569; font-size: 15px; line-height: 1.7; margin: 0 0 20px 0;">We hope this email finds you well. Please find below the summary of your invoice for payment.</p>
          <div style="background: #f8fafc; border-radius: 8px; padding: 24px; margin: 24px 0; border-left: 4px solid #00955c;">
            <h3 style="color: #1e293b; font-size: 16px; margin: 0 0 16px 0; font-weight: 600;">Invoice Details</h3>
            <table style="width: 100%; border-collapse: collapse;">
              <tr>
                <td style="padding: 8px 0; color: #64748b; font-size: 14px; width: 35%;">Invoice No.</td>
                <td style="padding: 8px 0; color: #1e293b; font-size: 14px; font-weight: 600;">${inv.invoice_number || "-"}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; color: #64748b; font-size: 14px;">Issue Date</td>
                <td style="padding: 8px 0; color: #1e293b; font-size: 14px;">${issueDateStr}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; color: #64748b; font-size: 14px;">Due Date</td>
                <td style="padding: 8px 0; color: #1e293b; font-size: 14px; font-weight: 600; color: #ef4444;">${dueDateStr}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; color: #64748b; font-size: 14px;">DO Reference</td>
                <td style="padding: 8px 0; color: #1e293b; font-size: 14px;">${doNumber}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; color: #64748b; font-size: 14px;">SO Reference</td>
                <td style="padding: 8px 0; color: #1e293b; font-size: 14px;">${soNumber}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; color: #64748b; font-size: 14px; border-top: 1px solid #e2e8f0; font-weight: 600;">Total Amount</td>
                <td style="padding: 8px 0; color: #00955c; font-size: 16px; font-weight: bold; border-top: 1px solid #e2e8f0;">Rp ${totalAmount.toLocaleString("id-ID")}</td>
              </tr>
            </table>
          </div>
          <p style="color: #475569; font-size: 15px; line-height: 1.7; margin: 24px 0;">The full invoice document is attached as a PDF. Please make the payment to the bank account specified in the attached invoice before the due date.</p>
          <p style="color: #475569; font-size: 15px; line-height: 1.7; margin: 24px 0 32px 0;">Should you have any questions or require further assistance, please contact our finance team.</p>
          <p style="color: #1e293b; font-size: 15px; line-height: 1.6; margin: 0;">Best regards,<br><strong style="font-size: 16px;">PT Anugerah Buana Sriwijaya</strong><br><span style="color: #64748b; font-size: 14px;">Finance Department</span></p>
        </div>
        <div style="background: #f8fafc; padding: 24px 40px; border-top: 1px solid #e2e8f0;">
          <p style="color: #94a3b8; font-size: 12px; text-align: center; margin: 0; line-height: 1.6;">This is an automated message from PT Anugerah Buana Sriwijaya.<br>Please do not reply directly to this email.<br><br>&copy; ${new Date().getFullYear()} PT Anugerah Buana Sriwijaya. All rights reserved.</p>
        </div>
      </div>`

      const res = await fetch("/api/send-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: doc.customerEmail,
          ...(ccList.length > 0 && { cc: ccList }),
          ...(bccList.length > 0 && { bcc: bccList }),
          subject: `Invoice ${doc.title} - PT Anugerah Buana Sriwijaya`,
          html: emailHtml,
          attachments,
        }),
      })
      const result = await readJsonResponse<{
        success?: boolean
        error?: string
      }>(res, "Email API")
      if (result.success) {
        notify.success(
          dict.MSG_EMAIL_SENT_SUCCESS || "Email Sent Successfully",
          (
            dict.MSG_EMAIL_SENT_SUCCESS_DESC ||
            "Email for %data% has been sent."
          ).replace("%data%", `[${doc.title}]`),
          undefined,
          true
        )
        // Automatically set status to Sent
        updateStatus(inv.id, "Sent")
      } else {
        throw new Error(result.error || "Email API did not confirm the send.")
      }
    } catch (err: any) {
      notify.error(dict.ERR_EMAIL_FAILED, err.message, aiTranslate(err.message))
    }
  }

  const editorVariables = [
    {
      id: "invoice_number",
      label: dict.LABEL_INVOICE_NUMBER || "Invoice Number",
    },
    { id: "invoice_date", label: dict.LABEL_ISSUE_DATE || "Invoice Date" },
    { id: "due_date", label: dict.LABEL_DUE_DATE || "Due Date" },
    { id: "company_name", label: dict.LABEL_COMPANY_NAME || "Company Name" },
    {
      id: "contact_person",
      label: dict.LABEL_CONTACT_PERSON || "Contact Person",
    },
    { id: "product_name", label: dict.LABEL_PRODUCT_NAME || "Product Name" },
    { id: "do_number", label: dict.LABEL_DO_NUMBER || "DO Number" },
    { id: "shipment_date", label: dict.LABEL_SHIPMENT_DATE || "Shipment Date" },
    { id: "delivered_date", label: "Delivered Date" },
    { id: "quantity", label: "Quantity" },
    { id: "price", label: dict.LABEL_PRICE_PER_L || "Price" },
    { id: "subtotal", label: dict.LABEL_SUBTOTAL || "Subtotal" },
    { id: "grand_total", label: dict.LABEL_GRAND_TOTAL || "Grand Total" },
    { id: "bank_accounts", label: dict.LABEL_BANK_ACCOUNTS || "Bank Accounts" },
  ]

  const variableValues = {
    invoice_number:
      formData.invoice_number || dict.LABEL_AUTO_GENERATED || "Auto-Generated",
    invoice_date: formData.issue_date
      ? format(new Date(formData.issue_date), "dd MMMM yyyy")
      : "",
    due_date: formData.due_date
      ? format(new Date(formData.due_date), "dd MMMM yyyy")
      : "",
    company_name: selectedCompanyInfo?.name || "",
    contact_person:
      selectedCompanyInfo?.contact_person ||
      selectedCompanyInfo?.details?.contact_person ||
      "",
    product_name: invoiceCalc?.soInfo?.product?.name || "",
    do_number: selectedDOs.map((d: any) => d.do_number).join(", "),
    shipment_date: "",
    delivered_date: "",
    quantity: new Intl.NumberFormat().format(
      invoiceCalc ? invoiceCalc.totalQty : formData.quantity
    ),
    price: new Intl.NumberFormat().format(
      invoiceCalc ? invoiceCalc.unitPrice : 0
    ),
    subtotal: new Intl.NumberFormat().format(
      invoiceCalc ? invoiceCalc.subtotal : totals.subtotal
    ),
    grand_total: new Intl.NumberFormat().format(
      invoiceCalc ? invoiceCalc.grandTotal : totals.grandTotal
    ),
    bank_accounts: formData.bank_accounts.map((b: any) => b.name).join(", "),
  }

  // Shared DO/SO source-mode switch — defined outside the mode conditionals
  // so `sourceMode` isn't narrowed and it renders in both modes
  const sourceModeSwitch = (
    <div className="flex-start flex items-center gap-5 rounded-lg bg-muted/10 p-2">
      <span
        className={cn(
          "text-sm font-medium",
          sourceMode !== "do" && "text-muted-foreground"
        )}
      >
        {dict.LABEL_SOURCE_BY_DO}
      </span>
      <div className="flex flex-col items-center gap-0.5">
        <Switch
          checked={sourceMode === "so"}
          onCheckedChange={(checked) => switchSourceMode(checked ? "so" : "do")}
          disabled={viewOnly}
        />
      </div>
      <span
        className={cn(
          "text-sm font-medium",
          sourceMode !== "so" && "text-muted-foreground"
        )}
      >
        {dict.LABEL_SOURCE_BY_SO}
      </span>
    </div>
  )

  if (!canView && !isLoading && !authLoading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <div className="space-y-2 text-center">
          <AlertCircle className="mx-auto size-8 text-destructive" />
          <h2 className="text-lg font-semibold">
            {dict.MSG_ACCESS_DENIED || "Access Denied"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {dict.MSG_NO_PERMISSION ||
              "You do not have permission to view this page."}
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="page-container">
      <div className="page-header shrink-0 flex-row items-center justify-between">
        <h1 className="page-title flex items-center gap-2">
          <Receipt className="size-5 text-primary" />
          {dict.MENU_INVOICE || "Invoices"}
        </h1>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            onClick={refresh}
            disabled={isLoading || isLoadingMore}
            title="Refresh Data"
          >
            <RefreshCw className={cn("size-4", isFetching && "animate-spin")} />
          </Button>
          <Dialog open={isOpen} onOpenChange={setIsOpen}>
            <DialogTrigger asChild>
              <Button
                size="icon"
                onClick={() => handleOpenDialog()}
                disabled={!canInsert}
                title={dict.BUTTON_NEW_INVOICE || "New Invoice"}
                aria-label={dict.BUTTON_NEW_INVOICE || "New Invoice"}
                className="md:h-9 md:w-auto md:gap-1.5 md:px-2.5"
              >
                <Plus className="size-4" />
                <span className="hidden md:inline">
                  {dict.BUTTON_NEW_INVOICE || "New Invoice"}
                </span>
              </Button>
            </DialogTrigger>
            <DialogContent className="overflow-hidden sm:max-w-3xl">
              <DialogHeader>
                <DialogTitle>
                  <Receipt className="mr-2 inline-block size-5" />
                  {viewOnly
                    ? formData.invoice_number
                    : editingItem
                      ? `${dict.BUTTON_EDIT || "Edit"} ${dict.MENU_INVOICE || "Invoice"}`
                      : `${dict.BUTTON_ADD || "New"} ${dict.MENU_INVOICE || "Invoice"}`}
                </DialogTitle>
                <DialogDescription />
              </DialogHeader>
              <form
                onSubmit={handleSubmit}
                id="invoice-form"
                className="relative max-h-[70vh] overflow-y-auto"
              >
                <div
                  className={cn(
                    `relative flex w-full flex-col gap-6 p-5 ${viewOnly ? "rounded-b-xl border-2 border-orange-500" : ""}`
                  )}
                >
                  {viewOnly && <div className="absolute inset-0 z-20"></div>}
                  <div className="space-y-6">
                    <div className="space-y-4">
                      {/* Invoice Number */}
                      <div className="grid gap-2">
                        <Label>
                          {dict.LABEL_INVOICE_NUMBER || "Invoice Number"}
                        </Label>
                        <Input
                          value={formData.invoice_number}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              invoice_number: e.target.value,
                            })
                          }
                          disabled={viewOnly || (editingItem && !canEdit)}
                          placeholder={dict.LABEL_AUTO_GENERATED}
                        />
                      </div>

                      {/* DO mode — multi-select picker */}
                      {sourceMode === "do" && (
                        <div className="grid gap-2">
                          <div className="flex items-center justify-between gap-2">
                            <Label className="flex items-center gap-1.5">
                              {dict.LABEL_DO_NUMBER || "Delivery Order"}
                              <span
                                className="text-xs font-bold text-destructive"
                                title="Required"
                              >
                                *
                              </span>
                            </Label>
                            {sourceModeSwitch}
                          </div>
                          <LiveSearch
                            key={`do-picker-${selectedDOs.length}`}
                            data={[]}
                            fetchData={async (query) => {
                              try {
                                let q = supabase
                                  .from("delivery_orders")
                                  .select(
                                    "*, company:companies!delivery_orders_company_id_fkey!inner(id, name, nickname, details), product:products(id, name, sku), so:sales_orders(id, so_number, po_number, so_date, quantity, unit_price, delivery_price_per_litre, discount, tax_details, shrinkage_tolerance, shrinkage_in_price, delivery_taxable)"
                                  )
                                  .in("status", ["Shipped", "Delivered"])
                                  .limit(8)
                                // Once a first DO is chosen, only DOs of the
                                // same SO + company may be added
                                if (selectedDOs.length > 0) {
                                  const first = selectedDOs[0]
                                  const lockedSoId = first.so?.id || first.so_id
                                  if (lockedSoId) q = q.eq("so_id", lockedSoId)
                                  if (first.company?.id)
                                    q = q.eq("company_id", first.company.id)
                                  const takenIds = selectedDOs.map(
                                    (d: any) => d.id
                                  )
                                  if (takenIds.length > 0)
                                    q = q.not(
                                      "id",
                                      "in",
                                      `(${takenIds.join(",")})`
                                    )
                                }
                                if (query) {
                                  const doSearch = constructMultiWordSearch(
                                    query,
                                    ["do_number"]
                                  )
                                  const companySearch =
                                    constructMultiWordSearch(query, ["name"])
                                  const { data: companies } = companySearch
                                    ? await supabase
                                        .from("companies")
                                        .select("id")
                                        .or(companySearch)
                                    : { data: [] }
                                  const companyIds = (companies || []).map(
                                    (c: any) => c.id
                                  )
                                  const orConditions: string[] = []
                                  if (doSearch) orConditions.push(doSearch)
                                  if (companyIds.length > 0)
                                    orConditions.push(
                                      `company_id.in.(${companyIds.join(",")})`
                                    )
                                  if (orConditions.length > 0)
                                    q = q.or(orConditions.join(","))
                                }
                                const { data } = await q
                                return data || []
                              } catch {
                                return []
                              }
                            }}
                            value={doSearchValue}
                            onSelect={(_val, item) => handleAddDO(item)}
                            keyField="id"
                            displayField={(d: any) =>
                              `${d.do_number} - ${d.company?.name || ""}`
                            }
                            defaultDisplay=""
                            searchColumns={["do_number", "company.name"]}
                            visualColumns={[
                              {
                                key: "status",
                                header: "",
                                className: "w-8 shrink-0",
                                render: (d) => statusBadge(d.status),
                              },
                              {
                                key: "do_number",
                                header: dict.LABEL_DO_NUMBER,
                                className: "w-2/5",
                                primary: true,
                              },
                              {
                                key: "company.name",
                                header: dict.LABEL_COMPANY_NAME,
                                className: "w-2/5",
                              },
                              {
                                key: "so.so_number",
                                header: dict.LABEL_SO_NUMBER,
                                className: "w-1/5",
                                render: (d) =>
                                  d.so?.so_number ? (
                                    <span className="font-mono">
                                      {d.so.so_number}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold whitespace-nowrap text-amber-600 dark:text-amber-400">
                                      {dict.LABEL_SO_PENDING}
                                    </span>
                                  ),
                              },
                            ]}
                            placeholder={dict.LABEL_ADD_DO || "Add DO..."}
                            emptyMessage={dict.NO_DATA}
                            disabled={viewOnly}
                          />
                          {selectedDOs.length > 0 && (
                            <div className="space-y-1.5">
                              {selectedDOs.map((d: any) => (
                                <div
                                  key={d.id}
                                  className="flex items-center justify-between rounded border bg-background px-3 py-2 text-sm"
                                >
                                  <div className="flex min-w-0 items-center gap-2">
                                    <Truck className="size-4 shrink-0 text-muted-foreground" />
                                    <span className="truncate font-mono font-medium">
                                      {d.do_number}
                                    </span>
                                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                                      {Number(d.quantity || 0).toLocaleString()}{" "}
                                      L
                                    </span>
                                  </div>
                                  {!viewOnly && (
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="size-6 shrink-0 text-destructive"
                                      onClick={() => handleRemoveDO(d.id)}
                                    >
                                      <X className="size-3.5" />
                                    </Button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* SO mode — direct Sales Order picker */}
                      {sourceMode === "so" && (
                        <div className="grid gap-2">
                          <div className="flex items-center justify-between gap-2">
                            <Label className="flex items-center gap-1.5">
                              {dict.LABEL_SO_REQUIRED || "Sales Order"}
                              <span
                                className="text-xs font-bold text-destructive"
                                title="Required"
                              >
                                *
                              </span>
                            </Label>
                            {sourceModeSwitch}
                          </div>
                          <LiveSearch
                            data={selectedSOInfo ? [selectedSOInfo] : []}
                            fetchData={async (query) => {
                              try {
                                let q = supabase
                                  .from("sales_orders")
                                  .select(
                                    "*, company:companies(id, name, nickname, details), product:products(id, name, sku)"
                                  )
                                  .in("status", [
                                    "Sent",
                                    "Approved",
                                    "Partial",
                                    "Fulfilled",
                                  ])
                                  .limit(8)
                                if (query) {
                                  const soSearch = constructMultiWordSearch(
                                    query,
                                    ["so_number"]
                                  )
                                  const companySearch =
                                    constructMultiWordSearch(query, ["name"])
                                  const { data: companies } = companySearch
                                    ? await supabase
                                        .from("companies")
                                        .select("id")
                                        .or(companySearch)
                                    : { data: [] }
                                  const companyIds = (companies || []).map(
                                    (c: any) => c.id
                                  )
                                  const orConditions: string[] = []
                                  if (soSearch) orConditions.push(soSearch)
                                  if (companyIds.length > 0)
                                    orConditions.push(
                                      `company_id.in.(${companyIds.join(",")})`
                                    )
                                  if (orConditions.length > 0)
                                    q = q.or(orConditions.join(","))
                                }
                                const { data } = await q
                                return data || []
                              } catch {
                                return []
                              }
                            }}
                            value={selectedSOInfo?.id || ""}
                            onSelect={(val, item) => handleSelectSO(val, item)}
                            keyField="id"
                            displayField={(s: any) =>
                              `${s.so_number} - ${s.company?.name || ""}`
                            }
                            defaultDisplay={
                              selectedSOInfo
                                ? `${selectedSOInfo.so_number} - ${selectedSOInfo.company?.name || selectedCompanyInfo?.name || ""}`
                                : ""
                            }
                            searchColumns={["so_number", "company.name"]}
                            visualColumns={[
                              {
                                key: "status",
                                header: "",
                                className: "w-8 shrink-0",
                                render: (s) => statusBadge(s.status),
                              },
                              {
                                key: "so_number",
                                header: dict.LABEL_SO_NUMBER,
                                className: "w-2/5",
                                primary: true,
                              },
                              {
                                key: "company.name",
                                header: dict.LABEL_COMPANY_NAME,
                                className: "w-2/5",
                              },
                              {
                                key: "quantity",
                                header: dict.LABEL_QUANTITY,
                                className: "w-1/5",
                                render: (s) => (
                                  <span className="font-mono">
                                    {Number(s.quantity || 0).toLocaleString()} L
                                  </span>
                                ),
                              },
                            ]}
                            placeholder={
                              dict.PLACEHOLDER_SELECT_SO_INVOICE ||
                              "Search SO number..."
                            }
                            emptyMessage={dict.NO_DATA}
                            disabled={viewOnly}
                          />
                        </div>
                      )}

                      {/* Customer Address — required */}
                      <div className="grid gap-2">
                        <Label className="flex items-center gap-1.5">
                          {dict.LABEL_ADDRESS || "Address"}
                          <span
                            className="text-xs font-bold text-destructive"
                            title="Required"
                          >
                            *
                          </span>
                        </Label>
                        {companyAddresses.length > 0 ? (
                          <Select
                            value={formData.address}
                            onValueChange={(val) =>
                              setFormData({ ...formData, address: val })
                            }
                            disabled={viewOnly}
                          >
                            <SelectTrigger className="h-13 w-full">
                              <SelectValue
                                placeholder={dict.PLACEHOLDER_SELECT_ADDRESS}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              {companyAddresses.map((addr, idx) => (
                                <SelectItem key={idx} value={addr.address}>
                                  <div className="flex flex-col items-start text-sm">
                                    <span className="font-semibold">
                                      {addr.label}
                                    </span>
                                    <span className="line-clamp-1 text-xs text-muted-foreground">
                                      {addr.address}
                                    </span>
                                  </div>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Input
                            value={formData.address || ""}
                            className="h-13"
                            onChange={(e) =>
                              setFormData({
                                ...formData,
                                address: e.target.value,
                              })
                            }
                            placeholder={dict.PLACEHOLDER_ENTER_ADDRESS}
                            disabled={viewOnly}
                          />
                        )}
                      </div>

                      {/* Dates & Status panel */}
                      <div className="grid grid-cols-1 gap-4 rounded-lg border bg-muted/10 p-4 md:grid-cols-3">
                        <div className="grid gap-2">
                          <Label className="flex items-center gap-2">
                            <Receipt className="size-4" />{" "}
                            {dict.LABEL_ISSUE_DATE || "Issue Date"}
                          </Label>
                          <Input
                            type="date"
                            value={formData.issue_date}
                            onChange={(e) =>
                              setFormData({
                                ...formData,
                                issue_date: e.target.value,
                              })
                            }
                            disabled={viewOnly}
                          />
                        </div>
                        <div className="grid gap-2">
                          <Label className="flex items-center gap-2">
                            <RefreshCw className="size-4" /> Payment Days
                          </Label>
                          <NumberInput
                            value={formData.payment_days}
                            onChange={(val) => handleDaysChange(val)}
                            rightBadge="Hari"
                            disabled={viewOnly}
                          />
                        </div>
                        <div className="grid gap-2">
                          <Label className="flex items-center gap-2">
                            <AlertCircle className="size-4" />{" "}
                            {dict.LABEL_DUE_DATE || "Due Date"}
                          </Label>
                          <Input
                            type="date"
                            value={formData.due_date}
                            onChange={(e) =>
                              handleDueDateChange(e.target.value)
                            }
                            disabled={viewOnly}
                          />
                        </div>
                      </div>

                      {/* Invoice Summary Panel — visible after DO(s)/SO selected */}
                      {invoiceCalc && (
                        <div className="overflow-hidden rounded-lg border bg-card text-card-foreground shadow-sm">
                          {/* Header banner showing summary + SO link */}
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-3">
                            <div className="flex items-center gap-2 text-xs font-semibold text-primary md:text-sm">
                              <Info className="size-4" />
                              <span>
                                {dict.LABEL_REVIEW_SUMMARY || "Review Summary"}
                              </span>
                            </div>
                            <div className="text-xs font-medium text-muted-foreground md:text-sm">
                              {dict.MENU_SALES_ORDER || "Sales Order"}:{" "}
                              <span className="font-mono font-semibold">
                                {invoiceCalc.soInfo?.so_number || "-"}
                              </span>
                            </div>
                          </div>

                          <div className="space-y-4 p-4 text-sm">
                            {/* DO List — DO mode */}
                            {sourceMode === "do" && selectedDOs.length > 0 && (
                              <div className="space-y-1.5 border-b border-border/40 pb-3">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="text-xs font-bold tracking-wider text-muted-foreground uppercase md:text-sm">
                                    {dict.LABEL_DO_LIST || "DO List"}
                                  </div>
                                  <span className="shrink-0 text-[9px] font-semibold tracking-wider text-muted-foreground/70 uppercase">
                                    Terkirim / Diterima
                                  </span>
                                </div>
                                <div className="divide-y divide-border/40">
                                  {selectedDOs.map((d: any) => {
                                    const b = getDoBilling(d)
                                    return (
                                      <div
                                        key={d.id}
                                        className={cn(
                                          "flex flex-col gap-0.5 px-1 py-1 text-[10px] md:flex-row md:items-center md:justify-between md:gap-2 md:py-1 md:text-xs",
                                          b.withinTolerance && "bg-amber-500/5",
                                          b.beyondTolerance && "bg-rose-500/5"
                                        )}
                                      >
                                        <span className="min-w-0 truncate font-mono">
                                          {d.do_number}
                                        </span>
                                        <span className="flex items-center gap-1.5 md:shrink-0">
                                          <span
                                            className="font-mono"
                                            title="Terkirim / Diterima (L)"
                                          >
                                            {b.sent.toLocaleString()}
                                            <span className="text-muted-foreground">
                                              {" / "}
                                            </span>
                                            <span
                                              className={cn(
                                                "font-semibold",
                                                b.beyondTolerance &&
                                                  "text-rose-600 dark:text-rose-400",
                                                b.withinTolerance &&
                                                  "text-amber-600 dark:text-amber-400",
                                                b.hasReceived &&
                                                  !b.withinTolerance &&
                                                  !b.beyondTolerance &&
                                                  "text-emerald-600 dark:text-emerald-400",
                                                !b.hasReceived &&
                                                  "text-muted-foreground"
                                              )}
                                            >
                                              {b.hasReceived
                                                ? Number(
                                                    b.received
                                                  ).toLocaleString()
                                                : "—"}
                                            </span>
                                            <span className="text-muted-foreground">
                                              {" L"}
                                            </span>
                                          </span>
                                          {d.status ? (
                                            <span
                                              className={cn(
                                                "inline-flex min-w-[68px] items-center justify-center rounded-full border px-1.5 py-0.5 text-[9px] font-bold uppercase md:min-w-[72px] md:px-2",
                                                getStatusBadgeClass(d.status)
                                              )}
                                            >
                                              {d.status}
                                            </span>
                                          ) : (
                                            <Skeleton className="h-5 w-[68px] rounded-full md:w-[72px]" />
                                          )}
                                        </span>
                                      </div>
                                    )
                                  })}
                                </div>
                              </div>
                            )}

                            {/* Delivery Progress — SO mode */}
                            {sourceMode === "so" && (
                              <div className="space-y-1.5 border-b border-border/40 pb-3">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="font-bold tracking-wider text-muted-foreground uppercase md:text-sm">
                                    {dict.LABEL_DELIVERY_PROGRESS ||
                                      "Delivery Progress"}
                                  </div>
                                  <span className="shrink-0 text-[9px] font-semibold tracking-wider text-muted-foreground/70 uppercase">
                                    Terkirim / Diterima
                                  </span>
                                </div>
                                {soDOs.length === 0 ? (
                                  soDOsLoading ? (
                                    <div className="divide-y divide-border/40">
                                      {[0, 1, 2].map((i) => (
                                        <div
                                          key={i}
                                          className="flex flex-col gap-0.5 px-1 py-1 text-[10px] md:flex-row md:items-center md:justify-between md:gap-2 md:py-1 md:text-xs"
                                        >
                                          <Skeleton className="h-[15px] w-40 md:h-[18px]" />
                                          <span className="flex items-center gap-1.5 md:shrink-0">
                                            <Skeleton className="h-[15px] w-20 md:h-[18px]" />
                                            <Skeleton className="h-5 w-[68px] rounded-full md:w-[72px]" />
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  ) : (
                                    <div className="text-xs text-muted-foreground">
                                      {dict.NO_DATA}
                                    </div>
                                  )
                                ) : (
                                  <>
                                    <div className="divide-y divide-border/40">
                                      {soDOs.map((d: any) => {
                                        const b = getDoBilling(d)
                                        return (
                                          <div
                                            key={d.id}
                                            className={cn(
                                              "flex flex-col gap-0.5 px-1 py-1 text-[10px] md:flex-row md:items-center md:justify-between md:gap-2 md:py-1 md:text-xs",
                                              b.withinTolerance &&
                                                "bg-amber-500/5",
                                              b.beyondTolerance &&
                                                "bg-rose-500/5"
                                            )}
                                          >
                                            <span className="min-w-0 truncate font-mono">
                                              {d.do_number}
                                            </span>
                                            <span className="flex items-center gap-1.5 md:shrink-0">
                                              <span
                                                className="font-mono"
                                                title="Terkirim / Diterima (L)"
                                              >
                                                {b.sent.toLocaleString()}
                                                <span className="text-muted-foreground">
                                                  {" / "}
                                                </span>
                                                <span
                                                  className={cn(
                                                    "font-semibold",
                                                    b.beyondTolerance &&
                                                      "text-rose-600 dark:text-rose-400",
                                                    b.withinTolerance &&
                                                      "text-amber-600 dark:text-amber-400",
                                                    b.hasReceived &&
                                                      !b.withinTolerance &&
                                                      !b.beyondTolerance &&
                                                      "text-emerald-600 dark:text-emerald-400",
                                                    !b.hasReceived &&
                                                      "text-muted-foreground"
                                                  )}
                                                >
                                                  {b.hasReceived
                                                    ? Number(
                                                        b.received
                                                      ).toLocaleString()
                                                    : "—"}
                                                </span>
                                                <span className="text-muted-foreground">
                                                  {" L"}
                                                </span>
                                              </span>
                                              {d.status ? (
                                                <span
                                                  className={cn(
                                                    "inline-flex min-w-[68px] items-center justify-center rounded-full border px-1.5 py-0.5 text-[9px] font-bold uppercase md:min-w-[72px] md:px-2",
                                                    getStatusBadgeClass(
                                                      d.status
                                                    )
                                                  )}
                                                >
                                                  {d.status}
                                                </span>
                                              ) : (
                                                <Skeleton className="h-5 w-[68px] rounded-full md:w-[72px]" />
                                              )}
                                            </span>
                                          </div>
                                        )
                                      })}
                                    </div>
                                    {(() => {
                                      const receivedTotal = soDOs.reduce(
                                        (sum: number, d: any) =>
                                          sum +
                                          (d.received_quantity != null
                                            ? Number(d.received_quantity)
                                            : 0),
                                        0
                                      )
                                      const soQty =
                                        Number(invoiceCalc.soInfo?.quantity) ||
                                        0
                                      // Tolerated shrinkage is acceptable and
                                      // still billed in full — only warn when
                                      // the loss actually exceeds tolerance.
                                      const allowedTotal =
                                        soQty *
                                        ((Number(
                                          invoiceCalc.soInfo
                                            ?.shrinkage_tolerance
                                        ) || 0) /
                                          100)
                                      if (
                                        soDOsLoading ||
                                        soQty <= 0 ||
                                        soQty - receivedTotal <= allowedTotal
                                      )
                                        return null
                                      return (
                                        <div className="flex items-start gap-2 rounded border border-amber-500/20 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-snug text-amber-600 dark:text-amber-400">
                                          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                                          <span>
                                            {dict.MSG_INCOMPLETE_DELIVERY.replace(
                                              "%delivered%",
                                              receivedTotal.toLocaleString()
                                            ).replace(
                                              "%total%",
                                              soQty.toLocaleString()
                                            )}
                                          </span>
                                        </div>
                                      )
                                    })()}
                                  </>
                                )}
                              </div>
                            )}

                            {/* Calculation Section */}
                            <div className="space-y-2.5">
                              <div className="text-xs font-bold tracking-wider text-muted-foreground uppercase md:text-sm">
                                {dict.LABEL_CALCULATION_DETAILS ||
                                  "Calculation Details"}
                              </div>
                              <div className="space-y-2">
                                {/* Base Price — the product part of the stated price */}
                                <div className="flex items-center justify-between text-xs md:text-sm">
                                  <div className="flex flex-col">
                                    <span className="font-medium text-foreground">
                                      {dict.LABEL_BASE_PRICE || "Base Price"}
                                    </span>
                                    <span className="text-[10px] text-muted-foreground md:text-xs">
                                      {Number(
                                        invoiceCalc.totalQty
                                      ).toLocaleString()}{" "}
                                      L × {SITE_CONFIG.currencySymbol}{" "}
                                      {Number(
                                        invoiceCalc.productUnitPrice
                                      ).toLocaleString()}
                                    </span>
                                  </div>
                                  <span className="font-mono font-medium">
                                    {SITE_CONFIG.currencySymbol}{" "}
                                    {Math.round(
                                      invoiceCalc.productBasePrice
                                    ).toLocaleString()}
                                  </span>
                                </div>

                                {/* Discount */}
                                {invoiceCalc.productDiscountAmount > 0 && (
                                  <div className="flex items-center justify-between text-xs md:text-sm">
                                    <div className="flex flex-col">
                                      <span className="font-medium text-red-600 dark:text-red-400">
                                        {dict.LABEL_PRICE_DISCOUNT ||
                                          "Price Discount"}
                                      </span>
                                      <span className="text-[10px] text-muted-foreground md:text-xs">
                                        {invoiceCalc.discountPercent}%
                                      </span>
                                    </div>
                                    <span className="font-mono font-medium text-red-600 dark:text-red-400">
                                      - {SITE_CONFIG.currencySymbol}{" "}
                                      {Math.round(
                                        invoiceCalc.productDiscountAmount
                                      ).toLocaleString()}
                                    </span>
                                  </div>
                                )}

                                {/* Shrinkage Tolerance (in price) */}
                                {invoiceCalc.productShrinkageAmount !== 0 && (
                                  <div className="flex items-center justify-between text-xs md:text-sm">
                                    <div className="flex flex-col">
                                      <span className="font-medium text-emerald-600 dark:text-emerald-400">
                                        {dict.LABEL_SHRINKAGE_TOLERANCE ||
                                          "Shrinkage Tolerance"}
                                      </span>
                                      <span className="text-[10px] text-muted-foreground md:text-xs">
                                        {Number(
                                          invoiceCalc.soInfo
                                            ?.shrinkage_tolerance
                                        ) || 0}
                                        %
                                      </span>
                                    </div>
                                    <span className="font-mono font-medium text-emerald-600 dark:text-emerald-400">
                                      + {SITE_CONFIG.currencySymbol}{" "}
                                      {Math.round(
                                        invoiceCalc.productShrinkageAmount
                                      ).toLocaleString()}
                                    </span>
                                  </div>
                                )}

                                {/* Delivery Fee — inside the price or added on top */}
                                {invoiceCalc.deliveryTotal > 0 && (
                                  <div className="flex items-center justify-between text-xs md:text-sm">
                                    <div className="flex flex-col">
                                      <span className="font-medium text-emerald-600 dark:text-emerald-400">
                                        {dict.LABEL_INVOICE_DELIVERY_FEE ||
                                          "Delivery Fee"}
                                        {invoiceCalc.deliveryInclusive &&
                                          " (included)"}
                                      </span>
                                      <span className="text-[10px] text-muted-foreground md:text-xs">
                                        {Number(
                                          invoiceCalc.totalQty
                                        ).toLocaleString()}{" "}
                                        L × {SITE_CONFIG.currencySymbol}{" "}
                                        {Number(
                                          invoiceCalc.deliveryRate
                                        ).toLocaleString()}
                                        /L
                                      </span>
                                    </div>
                                    <span className="font-mono font-medium text-emerald-600 dark:text-emerald-400">
                                      + {SITE_CONFIG.currencySymbol}{" "}
                                      {Math.round(
                                        invoiceCalc.deliveryTotal
                                      ).toLocaleString()}
                                    </span>
                                  </div>
                                )}

                                {/* Tax already contained in the gross price
                                    (product + delivery when the fee is inside it) */}
                                {invoiceCalc.taxInclusive &&
                                  invoiceCalc.embeddedTax > 0 && (
                                    <div className="flex items-center justify-between text-xs md:text-sm">
                                      <div className="flex flex-col">
                                        <span className="font-medium text-amber-600 dark:text-amber-400">
                                          {dict.LABEL_INVOICE_TAX_INCLUDED ||
                                            "Tax Included"}
                                        </span>
                                        <span className="text-[10px] text-muted-foreground md:text-xs">
                                          {invoiceCalc.appliedTaxes
                                            .filter((t: any) => t.enabled)
                                            .map(
                                              (t: any) =>
                                                `${t.name} ${t.rate}%`
                                            )
                                            .join(" + ")}
                                        </span>
                                      </div>
                                      <span className="font-mono font-medium text-amber-600 dark:text-amber-400">
                                        - {SITE_CONFIG.currencySymbol}{" "}
                                        {Math.round(
                                          invoiceCalc.embeddedTax
                                        ).toLocaleString()}
                                      </span>
                                    </div>
                                  )}

                                {/* Subtotal Divider */}
                                <div className="flex items-center justify-between border-t pt-2 text-xs font-bold md:text-sm">
                                  <span>
                                    {dict.LABEL_SUBTOTAL || "Subtotal"}
                                  </span>
                                  <span className="font-mono">
                                    {SITE_CONFIG.currencySymbol}{" "}
                                    {Math.round(
                                      invoiceCalc.subtotal
                                    ).toLocaleString()}
                                  </span>
                                </div>

                                {/* Taxes — interactive switches for edit-permitted
                                    users, read-only text for everyone else */}
                                {canToggleTaxes ? (
                                  <div className="space-y-2">
                                    {/* Delivery fee panel — rate, whether the
                                        price already contains it, and whether it
                                        is taxed */}
                                    <div className="space-y-2 rounded border bg-card p-3">
                                      <div className="flex items-center justify-between gap-3">
                                        <Label
                                          htmlFor="invoice-delivery-rate"
                                          className="text-xs font-medium"
                                        >
                                          {dict.LABEL_INVOICE_DELIVERY_FEE ||
                                            "Delivery Fee"}
                                        </Label>
                                        <div className="w-40 shrink-0">
                                          <NumberInput
                                            id="invoice-delivery-rate"
                                            value={
                                              Number(
                                                formData.delivery_price_per_litre
                                              ) || 0
                                            }
                                            onChange={(val) =>
                                              setFormData({
                                                ...formData,
                                                delivery_price_per_litre: val,
                                              })
                                            }
                                            leftBadge={
                                              SITE_CONFIG.currencySymbol
                                            }
                                            rightBadge="/ L"
                                            className="h-8"
                                          />
                                        </div>
                                      </div>
                                      <div className="flex items-center justify-between gap-3 border-t pt-2">
                                        <Label
                                          htmlFor="invoice-delivery-inclusive"
                                          className={cn(
                                            "cursor-pointer text-xs font-medium",
                                            !hasValidDeliveryFee &&
                                              "text-muted-foreground"
                                          )}
                                        >
                                          {dict.LABEL_INVOICE_PRICE_INCLUDES_DELIVERY ||
                                            "Price Includes Delivery Fee"}
                                        </Label>
                                        <Switch
                                          id="invoice-delivery-inclusive"
                                          checked={Boolean(
                                            formData.delivery_inclusive
                                          )}
                                          disabled={!hasValidDeliveryFee}
                                          onCheckedChange={(val) =>
                                            setFormData({
                                              ...formData,
                                              delivery_inclusive: val,
                                            })
                                          }
                                        />
                                      </div>
                                      <div className="flex items-center justify-between gap-3 border-t pt-2">
                                        <Label
                                          htmlFor="invoice-delivery-taxable"
                                          className={cn(
                                            "cursor-pointer text-xs font-medium",
                                            !hasValidDeliveryFee &&
                                              "text-muted-foreground"
                                          )}
                                        >
                                          {dict.LABEL_DELIVERY_TAXABLE ||
                                            "Include Delivery Fee in Tax (PPN)"}
                                        </Label>
                                        <Switch
                                          id="invoice-delivery-taxable"
                                          checked={formData.delivery_taxable}
                                          disabled={!hasValidDeliveryFee}
                                          onCheckedChange={(val) =>
                                            setFormData({
                                              ...formData,
                                              delivery_taxable: val,
                                            })
                                          }
                                        />
                                      </div>
                                    </div>
                                    {/* Treat the SO unit price as gross (tax-inclusive) */}
                                    <div className="flex items-center justify-between gap-3 rounded border bg-background p-2">
                                      <Label
                                        htmlFor="invoice-tax-inclusive"
                                        className="cursor-pointer text-xs font-medium"
                                      >
                                        {dict.LABEL_INVOICE_TAX_INCLUDED ||
                                          "Tax Included"}
                                      </Label>
                                      <Switch
                                        id="invoice-tax-inclusive"
                                        checked={Boolean(
                                          formData.tax_inclusive
                                        )}
                                        onCheckedChange={(val) =>
                                          setFormData({
                                            ...formData,
                                            tax_inclusive: val,
                                          })
                                        }
                                      />
                                    </div>
                                    {formData.tax_details.map(
                                      (tax: any, idx: number) => {
                                        const calculatedAmount =
                                          invoiceCalc.appliedTaxes.find(
                                            (t: any) => t.name === tax.name
                                          )?.amount || 0
                                        return (
                                          <div
                                            key={idx}
                                            className="flex flex-col gap-2 rounded border bg-background p-2 md:grid md:min-h-12 md:grid-cols-12 md:items-center md:gap-2"
                                          >
                                            <div className="flex items-center justify-between md:contents">
                                              <div className="col-span-3 truncate font-medium">
                                                <Label
                                                  htmlFor={`invoice-tax-${idx}`}
                                                  className="block cursor-pointer truncate text-xs"
                                                >
                                                  {tax.name}
                                                </Label>
                                              </div>
                                              <div className="col-span-2 flex items-center justify-center">
                                                <Switch
                                                  id={`invoice-tax-${idx}`}
                                                  checked={tax.enabled}
                                                  onCheckedChange={(val) => {
                                                    setFormData({
                                                      ...formData,
                                                      tax_details:
                                                        formData.tax_details.map(
                                                          (
                                                            t: any,
                                                            i: number
                                                          ) =>
                                                            i === idx
                                                              ? {
                                                                  ...t,
                                                                  enabled: val,
                                                                }
                                                              : t
                                                        ),
                                                    })
                                                  }}
                                                />
                                              </div>
                                            </div>
                                            <div className="grid w-full grid-cols-12 items-center gap-4 md:col-span-7 md:gap-2">
                                              <div className="col-span-6 min-w-0">
                                                <div
                                                  style={{
                                                    opacity: tax.enabled
                                                      ? 1
                                                      : 0.3,
                                                  }}
                                                  className="w-full transition-opacity"
                                                >
                                                  <NumberInput
                                                    className="text-right font-mono text-xs"
                                                    containerClassName="h-8 w-full bg-muted/50"
                                                    disabled
                                                    value={tax.rate}
                                                    onChange={() => {}}
                                                    rightBadge="%"
                                                  />
                                                </div>
                                              </div>
                                              <div className="col-span-6 flex min-w-0 justify-end text-right">
                                                <span
                                                  className={cn(
                                                    "block w-full truncate text-right font-mono text-xs font-medium transition-opacity",
                                                    tax.enabled
                                                      ? "text-foreground opacity-100"
                                                      : "text-muted-foreground opacity-30"
                                                  )}
                                                >
                                                  {SITE_CONFIG.currencySymbol}{" "}
                                                  {Math.round(
                                                    calculatedAmount
                                                  ).toLocaleString()}
                                                </span>
                                              </div>
                                            </div>
                                          </div>
                                        )
                                      }
                                    )}
                                  </div>
                                ) : (
                                  <>
                                    {invoiceCalc.taxInclusive &&
                                      invoiceCalc.embeddedTax > 0 && (
                                        <div className="flex items-center justify-between text-xs md:text-sm">
                                          <span className="font-medium text-muted-foreground">
                                            {dict.LABEL_INVOICE_TAX_INCLUDED ||
                                              "Tax Included"}{" "}
                                            (
                                            {invoiceCalc.appliedTaxes
                                              .filter((t: any) => t.enabled)
                                              .map(
                                                (t: any) =>
                                                  `${t.name} ${t.rate}%`
                                              )
                                              .join(" + ")}
                                            )
                                          </span>
                                          <span className="font-mono font-medium text-amber-600 dark:text-amber-400">
                                            - {SITE_CONFIG.currencySymbol}{" "}
                                            {Math.round(
                                              invoiceCalc.embeddedTax
                                            ).toLocaleString()}
                                          </span>
                                        </div>
                                      )}
                                    {invoiceCalc.appliedTaxes.map(
                                      (tax: any, idx: number) => {
                                        if (!tax.enabled) return null
                                        return (
                                          <div
                                            key={idx}
                                            className="flex items-center justify-between text-xs md:text-sm"
                                          >
                                            <span className="font-medium text-muted-foreground">
                                              {tax.name} ({tax.rate}%)
                                            </span>
                                            <span className="font-mono font-medium text-muted-foreground">
                                              + {SITE_CONFIG.currencySymbol}{" "}
                                              {Math.round(
                                                tax.amount
                                              ).toLocaleString()}
                                            </span>
                                          </div>
                                        )
                                      }
                                    )}
                                  </>
                                )}

                                {/* Grand Total */}
                                <div className="flex items-center justify-between border-t pt-2 text-sm font-bold md:text-base">
                                  <span>
                                    {dict.LABEL_GRAND_TOTAL || "Grand Total"}
                                  </span>
                                  <span className="font-mono text-base text-primary md:text-lg">
                                    {SITE_CONFIG.currencySymbol}{" "}
                                    {Math.round(
                                      invoiceCalc.grandTotal
                                    ).toLocaleString()}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Notes Rich Text Editor */}
                  <div className="space-y-6 border-t pt-4">
                    <RichTextEditor
                      label={dict.LABEL_NOTE}
                      value={formData.note}
                      onChange={(val) =>
                        setFormData({ ...formData, note: val || "" })
                      }
                      placeholder={dict.PLACEHOLDER_EDITOR}
                      isEnabled={formData.is_note_enabled}
                      readOnly={viewOnly}
                      onToggleEnabled={(val) =>
                        setFormData({ ...formData, is_note_enabled: val })
                      }
                      variables={editorVariables}
                      variableValues={variableValues}
                    />
                  </div>

                  {/* Selected Bank Accounts - exact copy style of Quotation page */}
                  <div className="grid grid-cols-1 border-t pt-4">
                    <div className="h-fit space-y-4 rounded-lg border bg-muted/10 p-4">
                      <Label className="text-base font-semibold">
                        {dict.LABEL_BANK_ACCOUNTS || "Bank Accounts"}
                      </Label>
                      <div className="flex flex-col gap-3 md:grid md:grid-cols-2">
                        {availableBanks.map((bank: any, idx) => {
                          const isSelected = formData.bank_accounts.some(
                            (b: any) => b.account_number === bank.account_number
                          )
                          return (
                            <div
                              key={idx}
                              className="flex items-start space-x-3 rounded border bg-background p-3"
                            >
                              <Checkbox
                                id={`bank-${idx}`}
                                checked={isSelected}
                                onCheckedChange={(checked) => {
                                  setFormData((prev) => ({
                                    ...prev,
                                    bank_accounts: checked
                                      ? [...prev.bank_accounts, bank]
                                      : prev.bank_accounts.filter(
                                          (b: any) =>
                                            b.account_number !==
                                            bank.account_number
                                        ),
                                  }))
                                }}
                                disabled={viewOnly}
                              />
                              <Label
                                htmlFor={`bank-${idx}`}
                                className="md:flex-start flex w-full cursor-pointer flex-col gap-1 text-sm leading-tight font-normal"
                              >
                                <div className="flex gap-4">
                                  <span className="font-semibold">
                                    {bank.name}
                                  </span>
                                  <span className="">
                                    {bank.account_number}
                                  </span>
                                </div>
                                <span className="text-[11px] text-muted-foreground">
                                  {bank.branch}
                                </span>
                                <span> {bank.account_name}</span>
                              </Label>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              </form>
              {!viewOnly && (
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setIsOpen(false)}
                  >
                    <X data-icon="inline-start" />
                    {dict.BUTTON_CANCEL}
                  </Button>
                  <Button
                    type="submit"
                    form="invoice-form"
                    disabled={isSaving || !canEdit}
                  >
                    {isSaving ? (
                      <ButtonLoader />
                    ) : (
                      <Save data-icon="inline-start" />
                    )}{" "}
                    {dict.BUTTON_SAVE}
                  </Button>
                </DialogFooter>
              )}
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Action bar and Sort Settings - exact copy style of Quotation page */}
      <div className="action-bar shrink-0">
        <div className="relative w-full min-w-0 flex-1">
          <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
          <Input
            placeholder={dict.PLACEHOLDER_SEARCH}
            className="pl-9"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {isFetching && (
            <Loader2 className="absolute top-2.5 right-2.5 size-4 animate-spin text-muted-foreground" />
          )}
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="h-9 w-32 shrink-0">
            <SelectValue placeholder={dict.LABEL_STATUS} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{dict.LABEL_ALL || "All"}</SelectItem>
            <SelectItem value="Draft">Draft</SelectItem>
            <SelectItem value="Sent">Sent</SelectItem>
            <SelectItem value="Partial">Partial</SelectItem>
            <SelectItem value="Paid">Paid</SelectItem>
            <SelectItem value="Cancelled">Cancelled</SelectItem>
          </SelectContent>
        </Select>

        <SortDialog
          sortLevels={sortLevels}
          sortColumns={sortColumns}
          onSortLevelsChange={setSortLevels}
        />
      </div>

      {/* Data Table */}
      <Card
        ref={containerRef}
        className="data-card custom-scrollbar flex-1 overflow-auto"
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{dict.LABEL_INVOICE_NUMBER || "Invoice No"}</TableHead>
              <TableHead>{dict.LABEL_COMPANY_NAME || "Company"}</TableHead>
              <TableHead className="text-center">
                {dict.LABEL_DATES || "Dates"}
              </TableHead>
              <TableHead className="text-right">
                {dict.LABEL_AMOUNTS || "Amounts"}
              </TableHead>
              <TableHead className="text-center">{dict.LABEL_STATUS}</TableHead>
              <TableHead className="text-right"> </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={6} className="p-0">
                  <SectionLoader />
                </TableCell>
              </TableRow>
            ) : invoices.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={6}
                  className="py-10 text-center text-muted-foreground"
                >
                  {dict.NO_DATA}
                </TableCell>
              </TableRow>
            ) : (
              invoices.map((i) => {
                const displayStatus = getInvoiceStatus(i)
                const amounts = calculateInvoiceTotals(i)
                return (
                  <TableRow
                    key={i.id}
                    className={cn(
                      "group cursor-pointer",
                      updatedRowId === i.id && "animate-row-highlight"
                    )}
                    onDoubleClick={() => handleOpenDialog(i, true)}
                    onAnimationEnd={() => {
                      if (updatedRowId === i.id) setUpdatedRowId(null)
                    }}
                  >
                    <TableCell className="font-medium">
                      {/* Mobile: stacked layout */}
                      <div className="flex flex-col gap-1.5 md:hidden">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm">{i.invoice_number}</span>
                          <span
                            className={cn(
                              "inline-flex shrink-0 items-center justify-center rounded-full border px-2 py-1 text-[10px] font-bold uppercase",
                              getStatusBadgeClass(displayStatus)
                            )}
                          >
                            {displayStatus}
                          </span>
                        </div>
                        <span className="truncate text-xs">
                          {i.company?.name || "-"}
                        </span>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="shrink-0 text-muted-foreground">
                            {format(new Date(i.issue_date), "dd MMM yyyy")}
                          </span>
                          <span className="shrink-0 font-medium text-destructive">
                            {format(new Date(i.due_date), "dd MMM yyyy")}
                          </span>
                          <span className="shrink-0 font-mono font-bold">
                            {SITE_CONFIG.currencySymbol}{" "}
                            {amounts.grandTotal.toLocaleString()}
                          </span>
                        </div>
                      </div>
                      {/* Desktop */}
                      <div className="hidden md:block">
                        <div className="text-sm">{i.invoice_number}</div>
                        {Array.isArray(i.do_refs) && i.do_refs.length > 0 && (
                          <div
                            className="max-w-[220px] truncate font-mono text-[11px] text-muted-foreground"
                            title={i.do_refs
                              .map((r: any) => r.do_number)
                              .join(", ")}
                          >
                            DO:{" "}
                            {i.do_refs.map((r: any) => r.do_number).join(", ")}
                          </div>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="max-md:hidden">
                      <div>{i.company?.name || "-"}</div>
                      {i.po?.product && (
                        <div
                          className="max-w-[220px] truncate text-[11px] text-muted-foreground"
                          title={i.po.product.name}
                        >
                          {i.po.product.sku
                            ? `${i.po.product.sku} - ${i.po.product.name}`
                            : i.po.product.name}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-center max-md:hidden">
                      <div className="text-xs">
                        {dict.LABEL_ISSUE_DATE?.split(" ")[0] || "Issue"}:{" "}
                        {format(new Date(i.issue_date), "dd MMM yyyy")}
                      </div>
                      <div className="text-xs font-medium text-destructive">
                        {dict.LABEL_DUE_DATE?.split(" ")[1] || "Due"}:{" "}
                        {format(new Date(i.due_date), "dd MMM yyyy")}
                      </div>
                    </TableCell>
                    <TableCell className="text-right max-md:hidden">
                      <div className="font-mono font-bold">
                        {SITE_CONFIG.currencySymbol}{" "}
                        {amounts.grandTotal.toLocaleString()}
                      </div>
                      <div className="font-mono text-xs text-green-600">
                        {dict.LABEL_PAID || "Paid"}:{" "}
                        {SITE_CONFIG.currencySymbol}{" "}
                        {Number(i.paid_amount).toLocaleString()}
                      </div>
                      <div className="font-mono text-[11px] text-muted-foreground">
                        Qty: {Number(i.quantity || 0).toLocaleString()} L
                      </div>
                    </TableCell>
                    <TableCell className="text-center align-middle max-md:hidden">
                      <span
                        className={cn(
                          "inline-flex w-20 items-center justify-center rounded-full border px-2 py-1 text-[10px] font-bold uppercase",
                          getStatusBadgeClass(displayStatus)
                        )}
                      >
                        {displayStatus}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="table_action"
                          size="sm"
                          onClick={() => handleOpenDialog(i)}
                          disabled={
                            !canEdit ||
                            i.status === "Paid" ||
                            i.status === "Partial"
                          }
                        >
                          <Pencil className="size-4" />
                        </Button>
                        <Button
                          variant="table_action"
                          size="sm"
                          onClick={() => handlePrint(i)}
                          disabled={!canPrint}
                        >
                          <Printer className="size-4" />
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="secondary"
                              size="icon"
                              className="size-8"
                              disabled={
                                i.status === "Paid" ||
                                i.status === "Partial" ||
                                (!canEdit && !canDelete)
                              }
                            >
                              <ChevronDown className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuSub>
                              <DropdownMenuSubTrigger>
                                <CheckCircle2 className="mr-2 size-4" /> Status
                              </DropdownMenuSubTrigger>
                              <DropdownMenuPortal>
                                <DropdownMenuSubContent>
                                  <DropdownMenuItem
                                    onClick={() => updateStatus(i.id, "Draft")}
                                    disabled={!canEdit}
                                    className="font-medium text-zinc-600 dark:text-zinc-400"
                                  >
                                    Draft
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onClick={() => updateStatus(i.id, "Sent")}
                                    disabled={!canEdit}
                                    className="font-medium text-amber-600 dark:text-amber-400"
                                  >
                                    Sent
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onClick={() => updateStatus(i.id, "Paid")}
                                    disabled={!canEdit}
                                    className="font-medium text-emerald-600 dark:text-emerald-400"
                                  >
                                    Paid
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onClick={() =>
                                      updateStatus(i.id, "Cancelled")
                                    }
                                    disabled={!canEdit}
                                    className="font-medium text-rose-600 dark:text-rose-400"
                                  >
                                    Cancelled
                                  </DropdownMenuItem>
                                </DropdownMenuSubContent>
                              </DropdownMenuPortal>
                            </DropdownMenuSub>
                            {canDelete && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onClick={() => handleDelete(i.id)}
                                  disabled={!canDelete}
                                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                                >
                                  <Trash2 className="mr-2 size-4" />{" "}
                                  {dict.BUTTON_DELETE || "Delete"}
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })
            )}

            {/* Infinite Scroll Sentinel */}
            <TableRow ref={sentinelRef} className="border-0">
              <TableCell colSpan={6} className="overflow-hidden border-0 p-0">
                {isLoadingMore && (
                  <div className="relative h-24 w-full">
                    <SectionLoader />
                  </div>
                )}
                {!hasMore && invoices.length > 0 && !isLoading && (
                  <div className="py-3 text-center text-xs text-danger/70 select-none">
                    — End of data —
                  </div>
                )}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </Card>

      {/* Summary Cards section - customized as per request for simple statuses */}
      <div className="grid shrink-0 grid-cols-4 gap-2 md:gap-4">
        <SummaryCard
          label={dict.LABEL_STATUS_DRAFT || "Draft"}
          value={stats?.draft ?? 0}
          icon={FileEdit}
          color="blue"
        />
        <SummaryCard
          label={dict.LABEL_STATUS_SENT || "Sent"}
          value={stats?.sent ?? 0}
          icon={Send}
          color="amber"
        />
        <SummaryCard
          label={dict.LABEL_STATUS_OVERDUE || "Overdue"}
          value={stats?.overdue ?? 0}
          icon={AlertTriangle}
          color="red"
        />
        <SummaryCard
          label={dict.LABEL_STATUS_PAID || "Paid"}
          value={stats?.paid ?? 0}
          icon={CheckCircle2}
          color="green"
        />
      </div>

      <DeleteConfirmationDialog
        isOpen={deleteConfirm !== null}
        onOpenChange={(open) => !open && setDeleteConfirm(null)}
        onConfirm={confirmDelete}
        title={dict.TITLE_DELETE || "Confirm Delete"}
        description={
          dict.MSG_DELETE_CONFIRM?.split("%data%")[0] ||
          "Are you sure you want to delete this invoice? This action cannot be undone."
        }
        dataName={deleteConfirm?.name}
        confirmText={dict.BUTTON_DELETE || "Delete"}
        cancelText={dict.BUTTON_CANCEL || "Cancel"}
        variant="destructive"
      />

      {previewDoc && (
        <Gallery
          docs={[previewDoc]}
          initialIndex={0}
          labels={{
            previewDocument: "Preview Invoice",
            clickToPreview: "Click to preview",
            previousPage: "Previous",
            nextPage: "Next",
            pageLabel: "Page",
            closePreview: "Close",
            download: "Download PDF",
            sendEmail: "Send to Customer",
            confirmEmail: "Are you sure you want to send this invoice to",
          }}
          attachmentOptions={{
            enabled: true,
            doRefs: Array.isArray(previewDoc.raw?.do_refs)
              ? previewDoc.raw.do_refs
              : [],
          }}
          onDownload={handleDownload}
          onSendEmail={handleSendEmail}
          onClose={() => setPreviewDoc(null)}
        />
      )}
    </div>
  )
}
