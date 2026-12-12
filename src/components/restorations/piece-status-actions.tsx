"use client";

import {
  ArrowRight,
  Ban,
  Check,
  CircleX,
  Eye,
  Handshake,
  History,
  Hourglass,
  Loader2,
  type LucideIcon,
  MessageCircleQuestion,
  MoreHorizontal,
  PackageOpen,
  RotateCcw,
  Search,
  SearchCheck,
  Store,
  ThumbsDown,
  Truck,
  Undo2,
} from "lucide-react";
import { useOptimistic, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { FormAlert } from "@/components/auth/form-alert";
import {
  ApproveWithPaymentDialog,
  DeliverWithBalanceDialog,
  type ApprovalPayment,
} from "@/components/payments/piece-payment-dialogs";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { can } from "@/domain/permissions";
import {
  availableTransitions,
  canMarkArrived,
  canReceiveFromReview,
  canReceiveFromWorkshop,
  canReturnToClient,
  canSendForReview,
  canSendToWorkshop,
  canUndoStatus,
  isClosedStatus,
  isInReview,
  PIECE_STATUS_LABELS,
  type PieceStatus,
  type PieceTransition,
} from "@/domain/piece-state-machine";
import type { PieceLocation } from "@/domain/restoration-status";
import type { AppRole } from "@/lib/roles";
import { cn } from "@/lib/utils";
import {
  changePieceStatus,
  markPiecesArrived,
  receiveFromWorkshop,
  receivePiecesFromReview,
  returnPiecesToClient,
  sendPiecesForReview,
  sendPiecesToWorkshop,
  undoPieceStatus,
} from "@/server/restorations/status-actions";

import type { WorkshopOption } from "./piece-fields";
import { LocationBadge, PieceStatusBadge, UrgentBadge } from "./status-badges";
import { canToggleUrgent, DeliveryDate, UrgentToggle } from "./urgent-toggle";

/** Texto del botón de cada cambio de estado (por estado de destino). */
export const ACTION_LABELS: Record<PieceStatus, string> = {
  registrada: "Registrar",
  en_consulta: "Poner en consulta",
  en_espera: "Esperar respuesta",
  aprobada: "Aprobar",
  observada: "Observar",
  entregada: "Entregar",
  rechazada: "Rechazar",
  sin_arreglo: "No tiene arreglo",
  anulada: "Anular",
};

export type StatusPiece = {
  id: string;
  code: string;
  status: PieceStatus;
  location: PieceLocation;
  arrivedAt: string | null;
  workshopId: string | null;
  /** Aprobada u Observada ya de vuelta del taller ("Lista para entregar", P47). */
  readyForDelivery: boolean;
  returnedAt: string | null;
  urgent: boolean;
  /** Fecha estimada de entrega (AAAA-MM-DD) de las urgentes; null si no la tiene. */
  estimatedDeliveryDate?: string | null;
  /** Fecha estimada de entrega del taller (AAAA-MM-DD); null si no se indicó. */
  workshopDeliveryDate?: string | null;
  /** Revisión en taller: último envío a revisar y última vuelta. */
  reviewSentAt?: string | null;
  reviewReturnedAt?: string | null;
  /**
   * Idas y vueltas del taller por trabajo y la última observación: con ellas se sabe
   * si la pieza está en el taller (Recibir del taller) o puede ir (Enviar al taller).
   */
  firstSentAt?: string | null;
  lastSentAt?: string | null;
  lastReturnedAt?: string | null;
  observedAt?: string | null;
};

const dateOrNull = (value: string | null | undefined) =>
  value ? new Date(value) : null;

/** Lo que la máquina de estados necesita de una pieza de la interfaz. */
export const snapshotOf = (piece: StatusPiece) => ({
  status: piece.status,
  arrivedAt: dateOrNull(piece.arrivedAt),
  workshopId: piece.workshopId,
  readyForDelivery: piece.readyForDelivery,
  returnedAt: dateOrNull(piece.returnedAt),
  reviewSentAt: dateOrNull(piece.reviewSentAt),
  reviewReturnedAt: dateOrNull(piece.reviewReturnedAt),
  firstSentAt: dateOrNull(piece.firstSentAt),
  lastSentAt: dateOrNull(piece.lastSentAt),
  lastReturnedAt: dateOrNull(piece.lastReturnedAt),
  observedAt: dateOrNull(piece.observedAt),
});

export type PendingChange = {
  to: PieceStatus;
  requiresNote: boolean;
  requiresWorkshop: boolean;
};

/** Requisitos de un cambio para varias piezas: basta que una lo exija. */
export function requirementsFor(
  transitions: readonly PieceTransition[],
): PendingChange | null {
  if (transitions.length === 0) return null;
  return {
    to: transitions[0]!.to,
    requiresNote: transitions.some((t) => t.requiresNote),
    requiresWorkshop: transitions.some((t) => t.requiresWorkshop),
  };
}

/** Necesita diálogo: nota, taller o una acción que no se deshace (estados finales). */
export const needsDialog = (change: PendingChange) =>
  change.requiresNote || change.requiresWorkshop || isClosedStatus(change.to);

/** Ubicación que se muestra al instante (optimista) tras pasar a `to`. */
export function locationAfter(
  to: PieceStatus,
  location: PieceLocation,
): PieceLocation {
  switch (to) {
    case "entregada":
      return "entregada";
    case "anulada":
      return "anulada";
    case "observada":
      return "sin_enviar";
    default:
      return location;
  }
}

const NONE = "ninguno";
/** «Cada una a su taller asignado» (envío masivo de piezas de varios talleres). */
const OWN = "propio";

/** Taller a elegir entre los activos (cambio de estado y revisión en taller). */
function WorkshopSelect({
  id,
  value,
  onChange,
  workshops,
  ownOption = false,
}: {
  id: string;
  value: string | null;
  onChange: (workshopId: string | null) => void;
  workshops: WorkshopOption[];
  /** Ofrece «Cada una a su taller asignado» (valor `OWN`). */
  ownOption?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Taller</Label>
      <Select
        value={value ?? NONE}
        onValueChange={(v) => onChange(v === NONE ? null : v)}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>Elige un taller</SelectItem>
          {ownOption ? (
            <SelectItem value={OWN}>Cada una a su taller asignado</SelectItem>
          ) : null}
          {workshops.map((w) => (
            <SelectItem key={w.id} value={w.id}>
              {w.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Confirmación de un cambio de estado con nota y/o taller cuando se requiere. */
export function StatusChangeDialog({
  open,
  onOpenChange,
  change,
  pieces,
  workshops,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  change: PendingChange | null;
  pieces: StatusPiece[];
  workshops: WorkshopOption[];
  onConfirm: (input: {
    note: string | null;
    workshopId: string | null;
  }) => Promise<string | null>;
}) {
  const [note, setNote] = useState("");
  const [workshopId, setWorkshopId] = useState<string | null>(
    pieces.length === 1 ? pieces[0]!.workshopId : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (!change) return null;

  const subject =
    pieces.length === 1 ? pieces[0]!.code : `${pieces.length} piezas`;
  const submit = () => {
    if (change.requiresNote && !note.trim()) {
      setError("Escribe una nota para este cambio de estado.");
      return;
    }
    if (change.requiresWorkshop && !workshopId) {
      setError("Elige el taller al que se envía la pieza.");
      return;
    }
    setError(null);
    startTransition(async () => {
      const message = await onConfirm({
        note: note.trim() || null,
        workshopId: change.requiresWorkshop ? workshopId : null,
      });
      if (message) {
        setError(message);
        return;
      }
      setNote("");
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {ACTION_LABELS[change.to]}: {subject}
          </DialogTitle>
          <DialogDescription>
            Pasa a «{PIECE_STATUS_LABELS[change.to]}».
            {isClosedStatus(change.to)
              ? change.to === "rechazada"
                ? " La pieza no se cobra; si el cliente cambia de opinión, se reactiva con «Retroceder estado»."
                : " Es un estado final: la pieza no se puede reactivar ni se cobra."
              : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {error ? <FormAlert>{error}</FormAlert> : null}
          {change.requiresWorkshop ? (
            <WorkshopSelect
              id="cambio-taller"
              value={workshopId}
              onChange={setWorkshopId}
              workshops={workshops}
            />
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="cambio-nota">
              {change.requiresNote ? "Nota (obligatoria)" : "Nota (opcional)"}
            </Label>
            <Textarea
              id="cambio-nota"
              rows={3}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button
            variant={isClosedStatus(change.to) ? "destructive" : "default"}
            onClick={submit}
            disabled={pending}
          >
            {pending ? "Guardando…" : `Confirmar: ${ACTION_LABELS[change.to]}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Lo que cambia en pantalla al recibir una pieza de la revisión (igual que
 * `reviewReturnChanges`): la Aprobada que se trabajó en ese viaje queda lista para entregar.
 */
export const reviewReturnOptimistic = (piece: StatusPiece, now: string) =>
  piece.status === "aprobada" && piece.reviewSentAt
    ? {
        reviewReturnedAt: now,
        firstSentAt: piece.firstSentAt ?? piece.reviewSentAt,
        lastSentAt: piece.reviewSentAt,
        lastReturnedAt: now,
        readyForDelivery: true,
      }
    : { reviewReturnedAt: now };

/** Textos del taller para piezas en Consulta o esperando respuesta (sin cambiar el estado). */
export const REVIEW_LABELS = {
  send: "Enviar al taller",
  back: "Recibir del taller",
} as const;

/** Textos de la ida y vuelta al taller por trabajo (sin cambiar el estado). */
export const WORKSHOP_LABELS = {
  send: "Enviar al taller",
  back: "Recibir del taller",
  /** «Enviar al taller» de una pieza que ya está ahí en revisión: se queda a trabajar. */
  stay: "Dejar en taller para trabajo",
} as const;

/**
 * La pieza ya está en el taller en revisión: «Enviar al taller» cierra la revisión y
 * la deja ahí por trabajo, en el mismo taller.
 */
export const inReviewAtWorkshop = (piece: StatusPiece) =>
  isInReview(snapshotOf(piece));

/** Texto de «Enviar al taller» para la pieza (o «Dejar en taller…» si está en revisión). */
export const sendLabel = (piece: StatusPiece) =>
  inReviewAtWorkshop(piece) ? WORKSHOP_LABELS.stay : WORKSHOP_LABELS.send;

/** El taller que comparten todas las piezas (para proponerlo en el diálogo). */
const sharedWorkshop = (pieces: readonly StatusPiece[]) => {
  const first = pieces[0]?.workshopId ?? null;
  return pieces.every((p) => p.workshopId === first) ? first : null;
};

/**
 * Elegir el taller y llevar ahí las piezas, sin cambiar su estado: a revisar
 * (`kind="revision"`, «Llevar al taller a revisar») o a restaurar (`kind="envio"`,
 * «Enviar al taller»). La ubicación pasa a En taller hasta que se marca que volvió.
 * Propone el taller que ya tienen asignado. Al enviar varias piezas que ya tienen
 * taller (de talleres distintos), propone «Cada una a su taller asignado»:
 * `onConfirm(null)` y cada pieza va al suyo. Si todas están ahí en revisión, el
 * envío las deja en ese taller por trabajo («Dejar en taller para trabajo») y no se
 * elige otro.
 */
export function ReviewDialog({
  open,
  onOpenChange,
  pieces,
  workshops,
  onConfirm,
  kind = "revision",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pieces: StatusPiece[];
  workshops: WorkshopOption[];
  onConfirm: (workshopId: string | null) => Promise<string | null>;
  kind?: "revision" | "envio";
}) {
  const shared = sharedWorkshop(pieces);
  const ownOption =
    kind === "envio" &&
    pieces.length > 1 &&
    pieces.every((p) => p.workshopId !== null);
  const [workshopId, setWorkshopId] = useState<string | null>(
    shared ?? (ownOption ? OWN : null),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (pieces.length === 0) return null;

  const stay =
    kind === "envio" && shared !== null && pieces.every(inReviewAtWorkshop);
  const stayWorkshop = stay
    ? (workshops.find((w) => w.id === shared)?.name ?? "el taller")
    : null;
  const subject =
    pieces.length === 1 ? pieces[0]!.code : `${pieces.length} piezas`;
  const submit = () => {
    if (!workshopId) {
      setError(
        kind === "envio"
          ? "Elige el taller al que se envía la pieza."
          : "Elige el taller al que se lleva la pieza.",
      );
      return;
    }
    setError(null);
    startTransition(async () => {
      const message = await onConfirm(workshopId === OWN ? null : workshopId);
      if (message) {
        setError(message);
        return;
      }
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {stay
              ? WORKSHOP_LABELS.stay
              : kind === "envio"
                ? WORKSHOP_LABELS.send
                : REVIEW_LABELS.send}
            : {subject}
          </DialogTitle>
          <DialogDescription>
            {stay
              ? `${pieces.length === 1 ? "La pieza se queda" : "Las piezas se quedan"} en ${stayWorkshop} para el trabajo. El estado no cambia; sigue «En taller» hasta que ${pieces.length === 1 ? "la recibas" : "las recibas"} de vuelta.`
              : kind === "envio"
                ? `El estado no cambia; ${pieces.length === 1 ? "la pieza queda" : "las piezas quedan"} «En taller» hasta que ${pieces.length === 1 ? "la recibas" : "las recibas"} de vuelta.`
                : `Sigue en «${PIECE_STATUS_LABELS[pieces[0]!.status]}»; queda «En taller» hasta que la recibas de vuelta.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {error ? <FormAlert>{error}</FormAlert> : null}
          {stay ? null : (
            <WorkshopSelect
              id={kind === "envio" ? "envio-taller" : "revision-taller"}
              value={workshopId}
              onChange={setWorkshopId}
              workshops={workshops}
              ownOption={ownOption}
            />
          )}
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={pending}>
            {pending
              ? "Guardando…"
              : stay
                ? "Confirmar: dejar en taller"
                : kind === "envio"
                  ? "Confirmar: enviar al taller"
                  : "Confirmar: enviar al taller"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Texto de «Retroceder estado» (corrige un cambio de estado hecho por error). */
export const UNDO_LABEL = "Retroceder estado";

/**
 * «Retroceder estado»: la pieza vuelve al estado anterior de su línea de tiempo. El
 * motivo es obligatorio y el retroceso queda registrado como un paso más (no se borra
 * nada del historial).
 */
export function UndoStatusDialog({
  open,
  onOpenChange,
  piece,
  previous,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  piece: StatusPiece;
  previous: PieceStatus | null;
  onConfirm: (reason: string) => Promise<string | null>;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (!previous) return null;

  const submit = () => {
    if (!reason.trim()) {
      setError("Escribe el motivo del retroceso.");
      return;
    }
    setError(null);
    startTransition(async () => {
      const message = await onConfirm(reason.trim());
      if (message) {
        setError(message);
        return;
      }
      setReason("");
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {UNDO_LABEL}: {piece.code}
          </DialogTitle>
          <DialogDescription>
            Vuelve de «{PIECE_STATUS_LABELS[piece.status]}» a «
            {PIECE_STATUS_LABELS[previous]}». Queda registrado en la línea de
            tiempo de la pieza.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {error ? <FormAlert>{error}</FormAlert> : null}
          <div className="space-y-1.5">
            <Label htmlFor="retroceso-motivo">Motivo (obligatorio)</Label>
            <Textarea
              id="retroceso-motivo"
              rows={3}
              maxLength={1000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={pending}>
            {pending ? "Guardando…" : `Confirmar: ${UNDO_LABEL.toLowerCase()}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Una acción sobre una pieza: botón en el panel o ítem del menú «Acciones». */
export type PieceAction = {
  key: string;
  label: string;
  onSelect: () => void;
  disabled: boolean;
  /** Lleva a un estado final (anular, rechazar…): se resalta en rojo. */
  destructive: boolean;
  /** Corrige un cambio hecho por error («Retroceder estado»): va aparte, en «Más acciones». */
  correction?: boolean;
};

export type PieceActionsInput = {
  restorationId: string;
  piece: StatusPiece;
  role: AppRole;
  workshops: WorkshopOption[];
  /** Es la última pieza por aprobar: "Aprobar" ofrece registrar el adelanto (11.2). */
  approvalPayment?: ApprovalPayment | null;
  /** Falta cobrar el saldo: "Entregar" se bloquea o pide confirmarlo (P45). */
  balanceDue?: boolean;
  /** Estado al que vuelve «Retroceder estado» (null: no hay, o no se ofrece aquí). */
  previousStatus?: PieceStatus | null;
};

/**
 * Acciones que el rol puede hacer sobre una pieza y sus diálogos (Pasos 8.4 y 8.6).
 * El cambio se ve al instante (optimista) y vuelve atrás si la BD lo rechaza.
 * Llegada, envío y vuelta del taller, devolución y la revisión en taller no cambian
 * el estado: solo la ubicación (P47). Lo usan el panel del detalle de la pieza y el menú de la tabla de la guía.
 */
export function usePieceActions({
  restorationId,
  piece,
  role,
  workshops,
  approvalPayment = null,
  balanceDue = false,
  previousStatus = null,
}: PieceActionsInput) {
  const [optimistic, setOptimistic] = useOptimistic(
    piece,
    (state, changes: Partial<StatusPiece>) => ({ ...state, ...changes }),
  );
  const [pending, startTransition] = useTransition();
  const [dialog, setDialog] = useState<PendingChange | null>(null);
  const [reviewDialog, setReviewDialog] = useState(false);
  const [sendDialog, setSendDialog] = useState(false);
  const [undoDialog, setUndoDialog] = useState(false);
  const [paymentDialog, setPaymentDialog] = useState<
    "aprobar" | "entregar" | null
  >(null);
  const canConfirmBalance = role === "admin" || role === "ventas";

  const snapshot = snapshotOf(piece);
  const transitions = availableTransitions(snapshot, role);
  const arrival = canMarkArrived(snapshot, role);
  const send = canSendToWorkshop(snapshot, role);
  const receive = canReceiveFromWorkshop(snapshot, role);
  const giveBack = canReturnToClient(snapshot, role);
  const toReview = canSendForReview(snapshot, role);
  const backFromReview = canReceiveFromReview(snapshot, role);
  const undo = canUndoStatus(snapshot, previousStatus, role);

  const run = (
    change: PendingChange,
    extra = { note: null as string | null, workshopId: null as string | null },
  ) =>
    new Promise<string | null>((resolve) => {
      startTransition(async () => {
        setOptimistic({
          status: change.to,
          location: locationAfter(change.to, piece.location),
          readyForDelivery: false,
        });
        const result = await changePieceStatus(
          restorationId,
          [piece.id],
          change.to,
          extra.note,
          extra.workshopId,
        );
        if ("error" in result) {
          toast.error(result.error);
          resolve(result.error);
        } else {
          toast.success(`${piece.code}: ${PIECE_STATUS_LABELS[change.to]}.`);
          resolve(null);
        }
      });
    });

  /** Acción que no cambia el estado: optimista y con aviso. */
  const act = (
    changes: Partial<StatusPiece>,
    call: () => Promise<{ ok: true } | { error: string }>,
    message: string,
  ) =>
    startTransition(async () => {
      setOptimistic(changes);
      const result = await call();
      if ("error" in result) toast.error(result.error);
      else toast.success(`${piece.code}: ${message}`);
    });

  /** "Llevar al taller a revisar" desde su diálogo: el mensaje de error o null. */
  const sendToReview = (workshopId: string | null) =>
    new Promise<string | null>((resolve) => {
      startTransition(async () => {
        setOptimistic({
          location: "en_taller",
          workshopId,
          reviewSentAt: new Date().toISOString(),
          reviewReturnedAt: null,
        });
        const result = await sendPiecesForReview(
          restorationId,
          [piece.id],
          workshopId,
        );
        if ("error" in result) {
          toast.error(result.error);
          resolve(result.error);
        } else {
          toast.success(`${piece.code}: enviada al taller.`);
          resolve(null);
        }
      });
    });

  /** "Enviar al taller" desde su diálogo: el mensaje de error o null. */
  const sendToWorkshop = (workshopId: string | null) =>
    new Promise<string | null>((resolve) => {
      startTransition(async () => {
        const now = new Date().toISOString();
        setOptimistic({
          location: "en_taller",
          workshopId,
          readyForDelivery: false,
          lastSentAt: now,
          firstSentAt: piece.firstSentAt ?? now,
          ...(inReviewAtWorkshop(piece) ? { reviewReturnedAt: now } : {}),
        });
        const result = await sendPiecesToWorkshop([piece.id], workshopId);
        if ("error" in result) {
          toast.error(result.error);
          resolve(result.error);
        } else {
          toast.success(
            inReviewAtWorkshop(piece)
              ? `${piece.code}: se queda en el taller para el trabajo.`
              : `${piece.code}: enviada al taller.`,
          );
          resolve(null);
        }
      });
    });

  /** «Retroceder estado» desde su diálogo: el mensaje de error o null. */
  const undoStatus = (reason: string) =>
    new Promise<string | null>((resolve) => {
      startTransition(async () => {
        const result = await undoPieceStatus(restorationId, piece.id, reason);
        if ("error" in result) {
          toast.error(result.error);
          resolve(result.error);
        } else {
          toast.success(`${piece.code}: estado retrocedido.`);
          resolve(null);
        }
      });
    });

  const actions: PieceAction[] = [];
  if (arrival) {
    actions.push({
      key: "llegada",
      label: "Marcar llegada a tienda",
      disabled: pending,
      destructive: false,
      onSelect: () =>
        act(
          { arrivedAt: new Date().toISOString(), location: "sin_enviar" },
          () => markPiecesArrived(restorationId, [piece.id]),
          "llegó a la tienda.",
        ),
    });
  }
  if (send) {
    actions.push({
      key: "enviar_taller",
      label: sendLabel(piece),
      disabled: pending,
      destructive: false,
      onSelect: () => setSendDialog(true),
    });
  }
  if (receive) {
    actions.push({
      key: "recibir",
      label: WORKSHOP_LABELS.back,
      disabled: pending,
      destructive: false,
      onSelect: () =>
        act(
          {
            readyForDelivery: true,
            location: "en_tienda",
            lastReturnedAt: new Date().toISOString(),
          },
          () => receiveFromWorkshop(restorationId, [piece.id]),
          "volvió del taller.",
        ),
    });
  }
  if (backFromReview) {
    actions.push({
      key: "vuelta_revision",
      label: REVIEW_LABELS.back,
      disabled: pending,
      destructive: false,
      onSelect: () =>
        act(
          {
            location: "en_tienda",
            ...reviewReturnOptimistic(piece, new Date().toISOString()),
          },
          () => receivePiecesFromReview(restorationId, [piece.id]),
          "volvió del taller.",
        ),
    });
  }
  if (toReview) {
    actions.push({
      key: "revision",
      label: REVIEW_LABELS.send,
      disabled: pending,
      destructive: false,
      onSelect: () => setReviewDialog(true),
    });
  }
  if (giveBack) {
    actions.push({
      key: "devolver",
      label: "Devolver al cliente",
      disabled: pending,
      destructive: false,
      onSelect: () =>
        act(
          { returnedAt: new Date().toISOString(), location: "entregada" },
          () => returnPiecesToClient(restorationId, [piece.id]),
          "devuelta al cliente.",
        ),
    });
  }
  for (const t of transitions) {
    const change = requirementsFor([t])!;
    actions.push({
      key: t.to,
      label: ACTION_LABELS[t.to],
      disabled:
        pending || (t.to === "entregada" && balanceDue && !canConfirmBalance),
      destructive: isClosedStatus(t.to),
      onSelect: () => {
        if (t.to === "aprobada" && approvalPayment)
          return setPaymentDialog("aprobar");
        if (t.to === "entregada" && balanceDue)
          return setPaymentDialog("entregar");
        return needsDialog(change) ? setDialog(change) : void run(change);
      },
    });
  }

  if (undo) {
    actions.push({
      key: "retroceso",
      label: UNDO_LABEL,
      disabled: pending,
      destructive: false,
      correction: true,
      onSelect: () => setUndoDialog(true),
    });
  }

  const dialogs = (
    <>
      {approvalPayment ? (
        <ApproveWithPaymentDialog
          key={
            paymentDialog === "aprobar" ? "aprobar-abierto" : "aprobar-cerrado"
          }
          open={paymentDialog === "aprobar"}
          onOpenChange={(open) => !open && setPaymentDialog(null)}
          restorationId={restorationId}
          pieceId={piece.id}
          pieceCode={piece.code}
          payment={approvalPayment}
          onDone={() => undefined}
        />
      ) : null}
      {balanceDue && canConfirmBalance ? (
        <DeliverWithBalanceDialog
          key={
            paymentDialog === "entregar"
              ? "entregar-abierto"
              : "entregar-cerrado"
          }
          open={paymentDialog === "entregar"}
          onOpenChange={(open) => !open && setPaymentDialog(null)}
          restorationId={restorationId}
          pieceIds={[piece.id]}
          subject={piece.code}
          onDone={() => undefined}
        />
      ) : null}
      <StatusChangeDialog
        key={dialog?.to ?? "estado-cerrado"}
        open={dialog !== null}
        onOpenChange={(open) => !open && setDialog(null)}
        change={dialog}
        pieces={[piece]}
        workshops={workshops}
        onConfirm={(extra) => run(dialog!, extra)}
      />
      <ReviewDialog
        key={reviewDialog ? "revision-abierta" : "revision-cerrada"}
        open={reviewDialog}
        onOpenChange={setReviewDialog}
        pieces={[piece]}
        workshops={workshops}
        onConfirm={sendToReview}
      />
      <ReviewDialog
        key={sendDialog ? "envio-abierto" : "envio-cerrado"}
        kind="envio"
        open={sendDialog}
        onOpenChange={setSendDialog}
        pieces={[piece]}
        workshops={workshops}
        onConfirm={sendToWorkshop}
      />
      <UndoStatusDialog
        key={undoDialog ? "retroceso-abierto" : "retroceso-cerrado"}
        open={undoDialog}
        onOpenChange={setUndoDialog}
        piece={piece}
        previous={previousStatus}
        onConfirm={undoStatus}
      />
    </>
  );

  return {
    /** La pieza con los cambios optimistas aplicados. */
    piece: optimistic,
    pending,
    actions,
    /** "Entregar" está disponible pero falta cobrar el saldo (P45). */
    balanceWarning: balanceDue && transitions.some((t) => t.to === "entregada"),
    dialogs,
  };
}

/**
 * Orden de preferencia de la acción principal (botón relleno): el siguiente paso
 * natural del flujo. Solo una acción se destaca; el resto va como secundaria.
 */
const PRIMARY_ORDER = [
  "entregada",
  "recibir",
  "vuelta_revision",
  "devolver",
  "aprobada",
  "enviar_taller",
  "llegada",
  "en_espera",
  "en_consulta",
  "revision",
] as const;

/**
 * Reparte las acciones en principal, secundarias y de cierre (destructivas). Los
 * cierres (anular, rechazar, no tiene arreglo) van aparte, en «Más acciones», salvo
 * que no haya ninguna otra acción: entonces se muestran como botones, para no
 * esconder la única acción posible. Todos piden confirmación en un diálogo.
 */
export function arrangeActions(actions: readonly PieceAction[]) {
  const regular = actions.filter((a) => !a.destructive && !a.correction);
  const closing = actions.filter((a) => a.destructive);
  const corrections = actions.filter((a) => a.correction);
  const primary =
    PRIMARY_ORDER.map((key) => regular.find((a) => a.key === key)).find(
      (a) => a !== undefined,
    ) ?? null;
  return {
    primary,
    secondary: regular.filter((a) => a !== primary),
    /** Cierres en el menú «Más acciones» (si hay otras acciones). */
    overflow: regular.length > 0 ? closing : [],
    /** Correcciones («Retroceder estado»): siempre en el menú «Más acciones». */
    corrections,
    /** Cierres como botones (si son las únicas acciones). */
    inlineClosing: regular.length > 0 ? [] : closing,
  };
}

/** Ícono de cada acción (por su `key`: la acción o el estado al que lleva). */
export const ACTION_ICONS: Record<string, LucideIcon> = {
  llegada: Store,
  enviar_taller: Truck,
  recibir: PackageOpen,
  vuelta_revision: SearchCheck,
  revision: Search,
  devolver: Undo2,
  registrada: RotateCcw,
  en_consulta: MessageCircleQuestion,
  en_espera: Hourglass,
  aprobada: Check,
  observada: Eye,
  entregada: Handshake,
  rechazada: ThumbsDown,
  sin_arreglo: CircleX,
  anulada: Ban,
  retroceso: History,
};

export function ActionIcon({ action }: { action: PieceAction }) {
  const Icon = ACTION_ICONS[action.key] ?? ArrowRight;
  return <Icon aria-hidden />;
}

/** Insignias del detalle de la pieza: más grandes que en tablas y tarjetas. */
const LARGE_BADGE_CLASS = "px-2.5 py-1 text-sm [&>svg]:size-3.5";

/**
 * Menú «Más acciones»: las correcciones («Retroceder estado») y los cierres de la
 * pieza, estos en rojo y apartados.
 */
function MoreActionsMenu({
  code,
  closing,
  corrections,
}: {
  code: string;
  closing: PieceAction[];
  corrections: PieceAction[];
}) {
  // La acción corre al cerrarse el menú, así su diálogo recibe el foco.
  const chosen = useRef<(() => void) | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="text-muted-foreground"
          title={`Más acciones de ${code}`}
        >
          <MoreHorizontal aria-hidden />
          Más acciones
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-48"
        onCloseAutoFocus={() => {
          const action = chosen.current;
          chosen.current = null;
          action?.();
        }}
      >
        {corrections.length > 0 ? (
          <>
            {corrections.map((a) => (
              <DropdownMenuItem
                key={a.key}
                disabled={a.disabled}
                onSelect={() => {
                  chosen.current = a.onSelect;
                }}
              >
                <ActionIcon action={a} />
                {a.label}
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
        {corrections.length > 0 && closing.length > 0 ? (
          <DropdownMenuSeparator />
        ) : null}
        {closing.length > 0 ? (
          <>
            <DropdownMenuLabel>Cerrar la pieza</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {closing.map((a) => (
              <DropdownMenuItem
                key={a.key}
                disabled={a.disabled}
                variant="destructive"
                onSelect={() => {
                  chosen.current = a.onSelect;
                }}
              >
                <ActionIcon action={a} />
                {a.label}
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Estado, ubicación y urgente de la pieza: insignias que solo informan. Quien puede
 * marcar "Urgente" (`role`) ve en su lugar el botón que lo marca o lo quita.
 */
function PieceStatusBadges({
  piece,
  pending,
  label = true,
  role,
}: {
  piece: StatusPiece;
  pending: boolean;
  /** Rótulo "Estado" encima (en la cabecera de la ficha sobra). */
  label?: boolean;
  /** Rol de quien mira: con permiso, "Urgente" es un botón. */
  role?: AppRole;
}) {
  return (
    <div className="space-y-1.5" data-testid="estado-pieza">
      {label ? (
        <p className="text-muted-foreground text-xs font-medium">Estado</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <PieceStatusBadge status={piece.status} className={LARGE_BADGE_CLASS} />
        <LocationBadge
          location={piece.location}
          className={LARGE_BADGE_CLASS}
        />
        {role && canToggleUrgent(piece, role) ? (
          <UrgentToggle
            variant="label"
            workshopDateEditable={can(role, "piezas.asignar-taller")}
            piece={{
              id: piece.id,
              code: piece.code,
              urgent: piece.urgent,
              estimatedDeliveryDate: piece.estimatedDeliveryDate,
              workshopDeliveryDate: piece.workshopDeliveryDate,
            }}
          />
        ) : piece.urgent ? (
          <UrgentBadge className={LARGE_BADGE_CLASS} />
        ) : null}
        {/* Toda pieza urgente lleva fecha de entrega; si no la tiene, se coloca aquí. */}
        {piece.urgent ? (
          <DeliveryDate
            piece={piece}
            editable={Boolean(role && canToggleUrgent(piece, role))}
            workshopDateEditable={Boolean(
              role && can(role, "piezas.asignar-taller"),
            )}
          />
        ) : null}
        {pending ? (
          <Loader2
            className="text-muted-foreground size-4 animate-spin"
            aria-label="Guardando"
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Lo que el rol puede hacer con la pieza (ver `usePieceActions`), aparte de las
 * insignias de estado. Jerarquía visual (Refactoring UI, NN/g, Material): una sola
 * acción principal (botón relleno), las demás secundarias (con borde) y los cierres,
 * que no se deshacen, apartados en «Más acciones» y con confirmación.
 */
function PieceActionBar({
  code,
  actions,
  balanceWarning,
  className,
}: {
  code: string;
  actions: PieceAction[];
  balanceWarning: boolean;
  className?: string;
}) {
  if (actions.length === 0) return null;
  const { primary, secondary, overflow, corrections, inlineClosing } =
    arrangeActions(actions);
  return (
    <div className={cn("space-y-2", className)}>
      <div
        className="flex flex-wrap items-center gap-2"
        aria-label={`Acciones de ${code}`}
        role="group"
      >
        {primary ? (
          <Button disabled={primary.disabled} onClick={primary.onSelect}>
            <ActionIcon action={primary} />
            {primary.label}
          </Button>
        ) : null}
        {secondary.map((a) => (
          <Button
            key={a.key}
            variant="outline"
            disabled={a.disabled}
            onClick={a.onSelect}
          >
            <ActionIcon action={a} />
            {a.label}
          </Button>
        ))}
        {inlineClosing.map((a) => (
          <Button
            key={a.key}
            variant="outline"
            className="text-destructive hover:text-destructive"
            disabled={a.disabled}
            onClick={a.onSelect}
          >
            <ActionIcon action={a} />
            {a.label}
          </Button>
        ))}
        {overflow.length > 0 || corrections.length > 0 ? (
          <MoreActionsMenu
            code={code}
            closing={overflow}
            corrections={corrections}
          />
        ) : null}
      </div>
      {balanceWarning ? (
        <p className="text-destructive text-sm">Falta cobrar el saldo</p>
      ) : null}
    </div>
  );
}

/** Estado y acciones de una pieza, uno debajo del otro. */
export function PieceStatusPanel({
  className,
  ...props
}: PieceActionsInput & { className?: string }) {
  const { piece, pending, actions, balanceWarning, dialogs } =
    usePieceActions(props);
  return (
    <div className={cn("space-y-4", className)}>
      <PieceStatusBadges piece={piece} pending={pending} />
      <PieceActionBar
        code={props.piece.code}
        actions={actions}
        balanceWarning={balanceWarning}
      />
      {dialogs}
    </div>
  );
}

/**
 * Cabecera de la ficha de la pieza, como la de la guía: a la izquierda el título
 * (`heading`, armado en el servidor) y debajo las insignias de estado; a la derecha
 * la barra de acciones. En pantallas angostas, las acciones van debajo.
 */
export function PieceHeader({
  heading,
  className,
  ...props
}: PieceActionsInput & { heading: React.ReactNode; className?: string }) {
  const { piece, pending, actions, balanceWarning, dialogs } =
    usePieceActions(props);
  return (
    <div
      className={cn(
        "flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between",
        className,
      )}
    >
      <div className="min-w-0 space-y-3">
        {heading}
        <PieceStatusBadges
          piece={piece}
          pending={pending}
          label={false}
          role={props.role}
        />
      </div>
      <PieceActionBar
        code={props.piece.code}
        actions={actions}
        balanceWarning={balanceWarning}
        className="lg:max-w-[50%] lg:[&>[role=group]]:justify-end lg:[&>p]:text-right"
      />
      {dialogs}
    </div>
  );
}
