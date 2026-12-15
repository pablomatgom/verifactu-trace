import { createSubmission, getSubmission, listSubmissions, retrySubmission } from "../api.js";
import { button, el, emptyState, errorState, skeleton, toast } from "../dom.js";
import { IN_PROGRESS, describeSubmission, formatDateTime } from "../lib.js";
import { busy, card, facts, submissionBadge } from "./common.js";

const POLLS = 10;
const POLL_MS = 2000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The submission of an invoice to the AEAT: where it is, why it failed, and a way to retry it.
export function submissionPanel(invoiceId) {
  const body = el("div", {}, skeleton(2));
  const panel = card("Envío a la AEAT", body, { id: "envio" });

  const draw = (submission) => {
    const state = describeSubmission(submission);
    const retry = state.retryable
      ? button("Reintentar envío", {
          variant: "primary",
          iconName: "refresh",
          onclick: (event) =>
            busy(event.currentTarget, async () => {
              try {
                const queued = await retrySubmission(submission.id);
                toast("Envío en cola de nuevo.");
                draw(queued);
                void follow(queued.id);
              } catch (error) {
                toast(error.message, "error");
              }
            }),
        })
      : null;
    body.replaceChildren(
      el("div", { class: "submission-head" }, submissionBadge(submission), IN_PROGRESS.includes(submission.status) ? el("span", { class: "muted" }, "Actualizando…") : null),
      facts([
        ["Intentos", String(submission.attempts)],
        ["Referencia AEAT", submission.aeat_reference],
        ["Último error", submission.last_error],
        ["Próximo intento", submission.next_attempt_at ? formatDateTime(submission.next_attempt_at) : null],
      ]),
      // replaceChildren writes a null as the text "null": only a real button goes in.
      ...(retry ? [retry] : []),
    );
  };

  // The worker takes the submission after the answer, so the page asks again a few times to show
  // where it ends up. It stops if the person leaves the page.
  const follow = async (submissionId) => {
    for (let poll = 0; poll < POLLS; poll += 1) {
      await wait(POLL_MS);
      if (!panel.isConnected) return;
      try {
        const current = await getSubmission(submissionId);
        draw(current);
        if (!IN_PROGRESS.includes(current.status)) return;
      } catch {
        return;
      }
    }
  };

  const load = async () => {
    try {
      const page = await listSubmissions({ invoice_id: invoiceId });
      if (page.items.length === 0) {
        body.replaceChildren(
          emptyState("send", "Sin envío", "Normalmente se envía sola al emitirla. Si no aparece, puedes solicitarlo.",
            button("Solicitar envío", {
              variant: "primary",
              iconName: "send",
              onclick: (event) =>
                busy(event.currentTarget, async () => {
                  try {
                    const created = await createSubmission(invoiceId);
                    toast("Envío solicitado.");
                    draw(created);
                    void follow(created.id);
                  } catch (error) {
                    toast(error.message, "error");
                  }
                }),
            })),
        );
        return;
      }
      const submission = page.items[0];
      draw(submission);
      if (IN_PROGRESS.includes(submission.status)) void follow(submission.id);
    } catch (error) {
      body.replaceChildren(errorState(error.message, load));
    }
  };

  void load();
  return panel;
}
