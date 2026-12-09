import { useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AdminGuard } from "@/components/AdminGuard";
import { PageCard, StatCard, Pill } from "@/components/dashboard/PageCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  getWaitlistStats,
  getWaitlistGrowth,
  getWaitlistSourceBreakdown,
  getWaitlistMembers,
  getWaitlistMemberDetail,
  verifyWaitlistMember,
  markWaitlistPriority,
  sendWaitlistInvite,
  beginWaitlistOnboarding,
  markWaitlistActivated,
  disableWaitlistMember,
  addWaitlistNote,
  type WaitlistSortBy,
} from "@/lib/waitlist/admin.functions";
import {
  getWaitlistImportUploadUrl,
  previewWaitlistImport,
  runWaitlistImportBatch,
  listWaitlistImportBatches,
  type ImportBatchProgress,
} from "@/lib/waitlist/import.functions";
import { WAITLIST_SOURCES, WAITLIST_STATUSES } from "@/lib/waitlist/shared";
import {
  Loader2,
  Search,
  Users,
  UploadCloud,
  ChevronLeft,
  ChevronRight,
  Copy,
  Check,
  RotateCcw,
  AlertTriangle,
} from "lucide-react";

export const Route = createFileRoute("/_app/admin/waitlist")({
  head: () => ({ meta: [{ title: "Waitlist — Eterna Admin" }] }),
  component: () => (
    <AdminGuard>
      <WaitlistAdminPage />
    </AdminGuard>
  ),
});

const PAGE_SIZE = 25;

function statusColor(status: string): string {
  switch (status) {
    case "ACTIVATED":
      return "#22C55E";
    case "INVITED":
    case "ONBOARDING":
      return "#3D9BFF";
    case "PRIORITY_ACCESS":
      return "#A855F7";
    case "VERIFIED":
    case "VERIFICATION_PENDING":
      return "#F59E0B";
    case "DECLINED":
    case "BOUNCED":
      return "#EF4444";
    default:
      return "#94A3B8";
  }
}

function WaitlistAdminPage() {
  const fetchStats = useServerFn(getWaitlistStats);
  const fetchGrowth = useServerFn(getWaitlistGrowth);
  const fetchSources = useServerFn(getWaitlistSourceBreakdown);
  const fetchMembers = useServerFn(getWaitlistMembers);
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [source, setSource] = useState("");
  const [sortBy, setSortBy] = useState<WaitlistSortBy>("newest");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const stats = useQuery({ queryKey: ["waitlist-stats"], queryFn: () => fetchStats() });
  const growth = useQuery({
    queryKey: ["waitlist-growth"],
    queryFn: () => fetchGrowth({ data: { days: 30 } }),
  });
  const sources = useQuery({
    queryKey: ["waitlist-sources"],
    queryFn: () => fetchSources(),
  });
  const members = useQuery({
    queryKey: ["waitlist-members", search, status, source, sortBy, page],
    queryFn: () =>
      fetchMembers({
        data: { page, pageSize: PAGE_SIZE, search, status, source, sortBy },
      }),
  });

  const refetchAll = () => {
    queryClient.invalidateQueries({ queryKey: ["waitlist-stats"] });
    queryClient.invalidateQueries({ queryKey: ["waitlist-sources"] });
    queryClient.invalidateQueries({ queryKey: ["waitlist-members"] });
    queryClient.invalidateQueries({ queryKey: ["waitlist-growth"] });
  };

  const totalPages = Math.max(1, Math.ceil((members.data?.total ?? 0) / PAGE_SIZE));

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row justify-between md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Waitlist</h1>
          <p className="text-white/60">Eterna Early Access — leads, imports, and conversion.</p>
        </div>
        <Button
          onClick={() => setImportOpen(true)}
          className="bg-blue-600 hover:bg-blue-500 text-white"
        >
          <UploadCloud className="size-4 mr-2" /> Import CSV
        </Button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-4">
        <StatCard label="Total Waitlist" value={stats.data?.total ?? "—"} />
        <StatCard label="New Today" value={stats.data?.new_today ?? "—"} accent="#22C55E" />
        <StatCard label="Verified" value={stats.data?.verified ?? "—"} accent="#F59E0B" />
        <StatCard label="Invited" value={stats.data?.invited ?? "—"} accent="#A855F7" />
        <StatCard label="Activated" value={stats.data?.activated ?? "—"} accent="#22C55E" />
        <StatCard
          label="Conversion Rate"
          value={stats.data ? `${stats.data.conversion_rate}%` : "—"}
        />
        <StatCard label="TECHCON26" value={stats.data?.techcon26 ?? "—"} accent="#3D9BFF" />
      </div>

      <PageCard title="GROWTH · LAST 30 DAYS" sub="Waitlist registrations by day">
        <div className="h-56">
          {growth.isLoading ? (
            <div className="h-full grid place-items-center text-sm text-muted-foreground">
              Loading…
            </div>
          ) : (growth.data ?? []).length === 0 ? (
            <div className="h-full grid place-items-center text-sm text-muted-foreground">
              No signups in this window yet.
            </div>
          ) : (
            <ResponsiveContainer>
              <BarChart data={growth.data ?? []}>
                <CartesianGrid stroke="oklch(0.94 0.02 285)" strokeDasharray="3 3" />
                <XAxis dataKey="date" fontSize={10} stroke="oklch(0.55 0.03 275)" />
                <YAxis fontSize={11} stroke="oklch(0.55 0.03 275)" allowDecimals={false} />
                <Tooltip
                  contentStyle={{ borderRadius: 12, border: "1px solid oklch(0.92 0.01 285)" }}
                />
                <Bar dataKey="count" fill="#3D9BFF" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </PageCard>

      <PageCard title="SOURCE BREAKDOWN">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-7 gap-3">
          {(sources.data ?? []).map((s) => (
            <div key={s.source} className="rounded-lg border border-white/10 bg-white/5 p-3">
              <div className="text-[10px] tracking-wider text-white/50 uppercase truncate">
                {s.source}
              </div>
              <div className="text-lg font-bold text-white mt-1">{s.count}</div>
            </div>
          ))}
        </div>
      </PageCard>

      <PageCard>
        <div className="flex flex-col md:flex-row gap-3 md:items-center justify-between mb-4">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-white/40" />
            <Input
              placeholder="Search by name, email, phone, or #"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className="pl-9 bg-white/5 border-white/10 text-white"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              className="h-9 rounded-md border border-white/10 bg-white/5 px-2 text-sm text-white"
            >
              <option value="">All statuses</option>
              {WAITLIST_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.replace(/_/g, " ")}
                </option>
              ))}
            </select>
            <select
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                setPage(1);
              }}
              className="h-9 rounded-md border border-white/10 bg-white/5 px-2 text-sm text-white"
            >
              <option value="">All sources</option>
              {WAITLIST_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as WaitlistSortBy)}
              className="h-9 rounded-md border border-white/10 bg-white/5 px-2 text-sm text-white"
            >
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
              <option value="number">Waitlist #</option>
              <option value="referrals">Most referrals</option>
            </select>
          </div>
        </div>

        {members.isLoading ? (
          <div className="p-12 flex justify-center">
            <Loader2 className="size-6 animate-spin text-white/40" />
          </div>
        ) : (members.data?.rows.length ?? 0) === 0 ? (
          <div className="p-12 text-center text-white/50">No waitlist members found.</div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="text-xs uppercase bg-white/5 text-white/50">
                  <tr>
                    <th className="px-4 py-3">#</th>
                    <th className="px-4 py-3">Name</th>
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3">Phone</th>
                    <th className="px-4 py-3">Source</th>
                    <th className="px-4 py-3">Joined</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Referrals</th>
                  </tr>
                </thead>
                <tbody>
                  {members.data?.rows.map((m) => (
                    <tr
                      key={m.id}
                      onClick={() => setSelectedId(m.id)}
                      className="border-b border-white/10 hover:bg-white/5 cursor-pointer"
                    >
                      <td className="px-4 py-3 font-mono text-white/70">{m.waitlist_number}</td>
                      <td className="px-4 py-3 text-white">{m.full_name}</td>
                      <td className="px-4 py-3 text-white/70">{m.email}</td>
                      <td className="px-4 py-3 text-white/70">
                        {m.country_code} {m.phone}
                      </td>
                      <td className="px-4 py-3 text-white/60">{m.source}</td>
                      <td className="px-4 py-3 text-white/60">
                        {new Date(m.joined_at).toLocaleDateString()}
                      </td>
                      <td className="px-4 py-3">
                        <Pill color={statusColor(m.status)}>{m.status.replace(/_/g, " ")}</Pill>
                      </td>
                      <td className="px-4 py-3 text-white/70">{m.referral_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between mt-4 text-xs text-white/50">
              <div>
                {members.data?.total.toLocaleString()} total · page {page} of {totalPages}
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="border-white/20 text-white hover:bg-white/10"
                >
                  <ChevronLeft className="size-4" />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="border-white/20 text-white hover:bg-white/10"
                >
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            </div>
          </>
        )}
      </PageCard>

      <MemberDetailDialog
        id={selectedId}
        onClose={() => setSelectedId(null)}
        onChanged={refetchAll}
      />
      <ImportCsvDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={refetchAll}
      />
    </div>
  );
}

// ================== Member detail dialog ==================

function MemberDetailDialog({
  id,
  onClose,
  onChanged,
}: {
  id: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const fetchDetail = useServerFn(getWaitlistMemberDetail);
  const verify = useServerFn(verifyWaitlistMember);
  const priority = useServerFn(markWaitlistPriority);
  const invite = useServerFn(sendWaitlistInvite);
  const onboarding = useServerFn(beginWaitlistOnboarding);
  const activated = useServerFn(markWaitlistActivated);
  const disable = useServerFn(disableWaitlistMember);
  const addNote = useServerFn(addWaitlistNote);

  const { data, refetch, isLoading } = useQuery({
    queryKey: ["waitlist-member-detail", id],
    queryFn: () => (id ? fetchDetail({ data: { id } }) : null),
    enabled: !!id,
  });

  const [busy, setBusy] = useState<string | null>(null);
  const [noteText, setNoteText] = useState("");
  const [disableReason, setDisableReason] = useState("");
  const [showDisableForm, setShowDisableForm] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const run = async (action: string, fn: () => Promise<unknown>) => {
    if (!id) return;
    setBusy(action);
    try {
      await fn();
      toast.success(`${action.replace(/_/g, " ")} applied.`);
      await refetch();
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(null);
    }
  };

  const member = data?.member;

  return (
    <Dialog
      open={!!id}
      onOpenChange={(o) => {
        if (!o) {
          onClose();
          setShowDisableForm(false);
          setInviteUrl(null);
          setNoteText("");
          setDisableReason("");
        }
      }}
    >
      <DialogContent className="max-w-3xl bg-[#0A1128] border-white/10 text-white max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Waitlist Member</DialogTitle>
          <DialogDescription className="text-white/60">
            Identity, verification, referral, and activity for this lead.
          </DialogDescription>
        </DialogHeader>

        {isLoading || !member ? (
          <div className="py-20 flex justify-center">
            <Loader2 className="size-8 animate-spin text-blue-500" />
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-lg font-semibold text-white">{member.full_name}</div>
                <div className="text-xs text-white/50 font-mono">
                  #{member.waitlist_number} · {member.referral_code}
                </div>
              </div>
              <Pill color={statusColor(member.status)}>{member.status.replace(/_/g, " ")}</Pill>
            </div>

            <div className="bg-white/5 border border-white/10 rounded-lg p-4">
              <h3 className="text-sm font-semibold text-white/80 border-b border-white/10 pb-2 mb-3">
                Contact Details
              </h3>
              <div className="grid grid-cols-2 gap-y-2 text-sm">
                <div className="text-white/50">Email</div>
                <div className="text-white">
                  {member.email}{" "}
                  {member.email_verified && <span className="text-emerald-400">✓</span>}
                </div>
                <div className="text-white/50">Phone</div>
                <div className="text-white">
                  {member.country_code} {member.phone}{" "}
                  {member.phone_verified && <span className="text-emerald-400">✓</span>}
                </div>
                <div className="text-white/50">Source</div>
                <div className="text-white">
                  {member.source} {member.source_event ? `· ${member.source_event}` : ""}
                </div>
                <div className="text-white/50">Joined</div>
                <div className="text-white">{new Date(member.joined_at).toLocaleString()}</div>
              </div>
            </div>

            <div className="bg-white/5 border border-white/10 rounded-lg p-4">
              <h3 className="text-sm font-semibold text-white/80 border-b border-white/10 pb-2 mb-3">
                Referral Information
              </h3>
              <div className="grid grid-cols-2 gap-y-2 text-sm">
                <div className="text-white/50">Referral Code</div>
                <div className="text-white font-mono">{member.referral_code}</div>
                <div className="text-white/50">Referrals Made</div>
                <div className="text-white">{member.referral_count}</div>
                <div className="text-white/50">Referred By</div>
                <div className="text-white">
                  {data.referred_by
                    ? `${data.referred_by.full_name} (#${data.referred_by.waitlist_number})`
                    : "—"}
                </div>
                <div className="text-white/50">Priority</div>
                <div className="text-white">{member.priority}</div>
              </div>
            </div>

            {member.notes && (
              <div className="bg-white/5 border border-white/10 rounded-lg p-4">
                <h3 className="text-sm font-semibold text-white/80 border-b border-white/10 pb-2 mb-3">
                  Notes
                </h3>
                <div className="text-sm text-white/70 whitespace-pre-wrap">{member.notes}</div>
              </div>
            )}

            {inviteUrl && (
              <div className="bg-blue-500/10 border border-blue-500/30 rounded-lg p-4">
                <div className="text-xs text-blue-300 uppercase font-semibold mb-2">
                  Invite link (share manually — no email is sent automatically)
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-xs text-white/80 truncate">{inviteUrl}</code>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(inviteUrl);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }}
                  >
                    {copied ? (
                      <Check className="size-4 text-emerald-400" />
                    ) : (
                      <Copy className="size-4 text-white/60" />
                    )}
                  </button>
                </div>
              </div>
            )}

            <div className="bg-white/5 border border-white/10 rounded-lg p-4">
              <h3 className="text-sm font-semibold text-white/80 border-b border-white/10 pb-2 mb-3">
                Activity Timeline
              </h3>
              {(data.audit_log ?? []).length === 0 ? (
                <div className="text-sm text-white/40">No admin actions yet.</div>
              ) : (
                <div className="space-y-2">
                  {data.audit_log.map((a) => (
                    <div key={a.id} className="text-xs bg-black/20 p-2 rounded">
                      <div className="flex justify-between text-white/50 mb-1">
                        <span className="uppercase font-semibold text-white/70">
                          {a.action.replace(/_/g, " ")}
                        </span>
                        <span>{new Date(a.created_at).toLocaleString()}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy !== null}
                onClick={() => run("verified", () => verify({ data: { member_id: member.id } }))}
                className="bg-emerald-600 hover:bg-emerald-500 text-white"
              >
                Verify
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() =>
                  run("marked_priority", () => priority({ data: { member_id: member.id } }))
                }
                className="border-purple-500/50 text-purple-300 hover:bg-purple-500/10"
              >
                Mark Priority
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy("invited");
                  try {
                    const res = await invite({ data: { member_id: member.id } });
                    setInviteUrl(res.invite_url);
                    toast.success("Marked as invited.");
                    await refetch();
                    onChanged();
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : "Action failed");
                  } finally {
                    setBusy(null);
                  }
                }}
                className="border-blue-500/50 text-blue-300 hover:bg-blue-500/10"
              >
                Send Invite
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() =>
                  run("onboarding_started", () => onboarding({ data: { member_id: member.id } }))
                }
                className="border-white/20 text-white hover:bg-white/10"
              >
                Begin Onboarding
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() =>
                  run("marked_activated", () => activated({ data: { member_id: member.id } }))
                }
                className="border-emerald-500/50 text-emerald-300 hover:bg-emerald-500/10"
              >
                Mark Activated
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => setShowDisableForm((v) => !v)}
                className="border-red-500/50 text-red-400 hover:bg-red-500/10"
              >
                Disable
              </Button>
            </div>

            {showDisableForm && (
              <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4 space-y-3">
                <Textarea
                  value={disableReason}
                  onChange={(e) => setDisableReason(e.target.value)}
                  placeholder="Reason for disabling this member (required)"
                  className="bg-black/40 border-white/10 text-white"
                />
                <Button
                  size="sm"
                  disabled={busy !== null || !disableReason.trim()}
                  onClick={() =>
                    run("disabled", () =>
                      disable({ data: { member_id: member.id, notes: disableReason } }),
                    )
                  }
                  className="bg-red-600 hover:bg-red-500 text-white"
                >
                  Confirm Disable
                </Button>
              </div>
            )}

            <div className="bg-white/5 border border-white/10 rounded-lg p-4 space-y-3">
              <div className="text-sm font-semibold text-white/80">Add Note</div>
              <Textarea
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="Internal note…"
                className="bg-black/40 border-white/10 text-white"
              />
              <Button
                size="sm"
                disabled={busy !== null || !noteText.trim()}
                onClick={async () => {
                  await run("note_added", () =>
                    addNote({ data: { member_id: member.id, notes: noteText } }),
                  );
                  setNoteText("");
                }}
                className="bg-blue-600 hover:bg-blue-500 text-white"
              >
                Save Note
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ================== CSV import dialog ==================

type PreviewSummary = {
  batch_id: string;
  total_records: number;
  new_records: number;
  duplicate_records: number;
  invalid_email_records: number;
  invalid_phone_records: number;
  invalid_records: number;
};

type BatchHistoryRow = {
  id: string;
  filename: string;
  source: string;
  source_event: string | null;
  status: string;
  total_records: number;
  new_records: number;
  duplicate_records: number;
  invalid_records: number;
  invalid_email_records: number;
  invalid_phone_records: number;
  processed_records: number;
  imported_records: number;
  failed_records: number;
  created_at: string;
  confirmed_at: string | null;
};

function ImportCsvDialog({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const getUploadUrl = useServerFn(getWaitlistImportUploadUrl);
  const preview = useServerFn(previewWaitlistImport);
  const runBatch = useServerFn(runWaitlistImportBatch);
  const fetchHistory = useServerFn(listWaitlistImportBatches);

  const history = useQuery({
    queryKey: ["waitlist-import-batches"],
    queryFn: () => fetchHistory(),
    enabled: open,
  });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [sourceEvent, setSourceEvent] = useState("TECHCON26");
  const [stage, setStage] = useState<"pick" | "uploading" | "previewing" | "review" | "running">(
    "pick",
  );
  const [batchId, setBatchId] = useState<string | null>(null);
  const [previewSummary, setPreviewSummary] = useState<PreviewSummary | null>(null);
  const [progress, setProgress] = useState<ImportBatchProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const reset = () => {
    setStage("pick");
    setBatchId(null);
    setPreviewSummary(null);
    setProgress(null);
    setError(null);
    setRunning(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleFile = async (file: File) => {
    setError(null);
    setStage("uploading");
    try {
      const { url, token, path } = await getUploadUrl({ data: { filename: file.name } });
      const res = await fetch(url, {
        method: "PUT",
        headers: { "x-upsert": "true", authorization: `Bearer ${token}` },
        body: file,
      });
      if (!res.ok) throw new Error(`Upload failed (${res.status})`);

      setStage("previewing");
      const result = await preview({
        data: {
          storage_path: path,
          filename: file.name,
          source: "EVENT",
          source_event: sourceEvent || null,
        },
      });
      setPreviewSummary(result);
      setBatchId(result.batch_id);
      setStage("review");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed");
      setStage("pick");
    }
  };

  // Drives the batch loop for a given batch id. Safe to call again after a
  // failure (Resume) or after reopening the dialog on an in-progress batch
  // (browser refresh) — the server always continues from the batch's own
  // persisted last_processed_offset, never from client state.
  const runToCompletion = async (id: string) => {
    setStage("running");
    setError(null);
    setRunning(true);
    try {
      let done = false;
      while (!done) {
        const p = await runBatch({ data: { batch_id: id } });
        setProgress(p);
        done = p.done;
      }
      onImported();
      history.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import batch failed.");
    } finally {
      setRunning(false);
    }
  };

  const resumeExisting = (row: BatchHistoryRow) => {
    setBatchId(row.id);
    setPreviewSummary({
      batch_id: row.id,
      total_records: row.total_records,
      new_records: row.new_records,
      duplicate_records: row.duplicate_records,
      invalid_email_records: row.invalid_email_records,
      invalid_phone_records: row.invalid_phone_records,
      invalid_records: row.invalid_records,
    });
    setProgress({
      total_records: row.total_records,
      new_records: row.new_records,
      duplicate_records: row.duplicate_records,
      invalid_records: row.invalid_records,
      invalid_email_records: row.invalid_email_records,
      invalid_phone_records: row.invalid_phone_records,
      processed_records: row.processed_records,
      imported_records: row.imported_records,
      failed_records: row.failed_records,
      percentage_complete:
        row.new_records > 0
          ? Math.round((row.processed_records / row.new_records) * 1000) / 10
          : 100,
      status: row.status === "COMPLETED" ? "COMPLETED" : "IMPORTING",
      done: row.status === "COMPLETED",
    });
    runToCompletion(row.id);
  };

  const resumableBatches = (history.data ?? []).filter(
    (b: BatchHistoryRow) => b.status === "IMPORTING" || b.status === "FAILED",
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          reset();
          onClose();
        }
      }}
    >
      <DialogContent className="max-w-lg bg-[#0A1128] border-white/10 text-white max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Import Waitlist CSV</DialogTitle>
          <DialogDescription className="text-white/60">
            Upload a CSV with Name, Email, and Phone columns. Nothing is written until you start the
            import, which runs in resumable batches.
          </DialogDescription>
        </DialogHeader>

        {stage === "pick" && (
          <div className="space-y-4">
            {resumableBatches.length > 0 && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
                <div className="text-xs font-semibold text-amber-300 uppercase flex items-center gap-1.5">
                  <AlertTriangle className="size-3.5" /> Unfinished imports
                </div>
                {resumableBatches.map((b: BatchHistoryRow) => (
                  <div key={b.id} className="flex items-center justify-between text-sm">
                    <div className="text-white/80">
                      {b.filename}{" "}
                      <span className="text-white/50">
                        ({b.processed_records.toLocaleString()}/{b.new_records.toLocaleString()})
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => resumeExisting(b)}
                      className="h-7 border-amber-500/40 text-amber-300 hover:bg-amber-500/10"
                    >
                      <RotateCcw className="size-3 mr-1.5" /> Resume
                    </Button>
                  </div>
                ))}
              </div>
            )}
            <div>
              <label className="text-xs uppercase tracking-wider text-white/50">Source Event</label>
              <Input
                value={sourceEvent}
                onChange={(e) => setSourceEvent(e.target.value)}
                placeholder="e.g. TECHCON26"
                className="mt-1.5 bg-white/5 border-white/10 text-white"
              />
            </div>
            <label className="block cursor-pointer border border-dashed border-white/20 rounded-lg p-6 text-center hover:border-blue-500 transition">
              <UploadCloud className="size-6 mx-auto text-white/50 mb-2" />
              <div className="text-sm text-white/70">Click to select a CSV file</div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFile(f);
                }}
              />
            </label>
            {error && <div className="text-sm text-red-400">{error}</div>}
          </div>
        )}

        {(stage === "uploading" || stage === "previewing") && (
          <div className="py-10 flex flex-col items-center gap-3 text-white/60">
            <Loader2 className="size-8 animate-spin text-blue-500" />
            {stage === "uploading" && "Uploading file…"}
            {stage === "previewing" && "Validating records…"}
          </div>
        )}

        {stage === "review" && previewSummary && (
          <div className="space-y-4">
            <SummaryGrid summary={previewSummary} />
            {error && <div className="text-sm text-red-400">{error}</div>}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={reset} className="text-white hover:bg-white/10">
                Cancel
              </Button>
              <Button
                onClick={() => batchId && runToCompletion(batchId)}
                disabled={previewSummary.new_records === 0}
                className="bg-blue-600 hover:bg-blue-500 text-white"
              >
                Start Import ({previewSummary.new_records.toLocaleString()} records)
              </Button>
            </div>
          </div>
        )}

        {stage === "running" && progress && (
          <div className="space-y-4">
            <div>
              <div className="flex justify-between text-xs text-white/60 mb-1.5">
                <span>
                  Processed {progress.processed_records.toLocaleString()} /{" "}
                  {progress.new_records.toLocaleString()} new records
                </span>
                <span>{progress.percentage_complete}%</span>
              </div>
              <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-blue-500 transition-all"
                  style={{ width: `${Math.min(100, progress.percentage_complete)}%` }}
                />
              </div>
              <div className="mt-1 text-[11px] text-white/40">
                {progress.total_records.toLocaleString()} total in file — includes{" "}
                {progress.duplicate_records.toLocaleString()} duplicate and{" "}
                {progress.invalid_records.toLocaleString()} invalid rows excluded before import.
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm">
              <ProgressStat label="Imported" value={progress.imported_records} tone="emerald" />
              <ProgressStat label="Duplicates" value={progress.duplicate_records} tone="amber" />
              <ProgressStat
                label="Invalid"
                value={progress.invalid_records}
                sub={`${progress.invalid_email_records} email · ${progress.invalid_phone_records} phone`}
                tone="slate"
              />
              <ProgressStat label="Failed" value={progress.failed_records} tone="red" />
            </div>

            {running && (
              <div className="flex items-center gap-2 text-sm text-white/60">
                <Loader2 className="size-4 animate-spin text-blue-500" /> Importing…
              </div>
            )}

            {error && !running && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 space-y-2">
                <div className="text-sm text-red-300">{error}</div>
                <div className="text-xs text-white/50">
                  No records were duplicated by this failure — it's safe to resume.
                </div>
                <Button
                  size="sm"
                  onClick={() => batchId && runToCompletion(batchId)}
                  className="bg-red-600 hover:bg-red-500 text-white"
                >
                  <RotateCcw className="size-3.5 mr-1.5" /> Resume Import
                </Button>
              </div>
            )}

            {progress.done && !running && (
              <div className="flex justify-end">
                <Button
                  onClick={() => {
                    reset();
                    onClose();
                  }}
                  className="bg-blue-600 hover:bg-blue-500 text-white"
                >
                  Done
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ProgressStat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: number;
  sub?: string;
  tone: "emerald" | "amber" | "red" | "slate";
}) {
  const toneClass =
    tone === "emerald"
      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
      : tone === "amber"
        ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
        : tone === "red"
          ? "border-red-500/30 bg-red-500/10 text-red-300"
          : "border-white/10 bg-white/5 text-white";
  return (
    <div className={`rounded-lg border p-3 ${toneClass}`}>
      <div className="text-[10px] uppercase opacity-80">{label}</div>
      <div className="text-xl font-bold">{value.toLocaleString()}</div>
      {sub && <div className="text-[10px] opacity-60 mt-0.5">{sub}</div>}
    </div>
  );
}

function SummaryGrid({ summary }: { summary: PreviewSummary }) {
  const rows = [
    ["Total Records", summary.total_records],
    ["New Records", summary.new_records],
    ["Duplicates", summary.duplicate_records],
    ["Invalid Emails", summary.invalid_email_records],
    ["Invalid Phones", summary.invalid_phone_records],
  ] as const;
  return (
    <div className="grid grid-cols-2 gap-3">
      {rows.map(([label, value]) => (
        <div key={label} className="rounded-lg border border-white/10 bg-white/5 p-3">
          <div className="text-[10px] uppercase text-white/50">{label}</div>
          <div className="text-xl font-bold text-white">{value.toLocaleString()}</div>
        </div>
      ))}
    </div>
  );
}
