import { useState } from "react";
import { Button } from "../ui/button.js";
import { Textarea } from "../ui/textarea.js";
import type { Brief, Work } from "./inbox-work.js";
import type { Change } from "./inbox-request-panels.js";

export function OwnerReview({
  work,
  review,
  send,
  disabled,
}: {
  work: Work;
  review: NonNullable<Brief["ownerReview"]>;
  send: (change: Change) => void;
  disabled: boolean;
}) {
  const [detail, setDetail] = useState("");
  const [checked, setChecked] = useState(false);
  const items = [review.writeId, review.testId].map((id) =>
    work.assignments?.find((a) => a.id === id && a.status === "finished"),
  );
  const complete = items.every(
    (item) => item?.evidence || item?.result || item?.summary,
  );
  const submit = (verdict: "approved" | "changes") =>
    send({
      action: "reviewWork",
      reviewId: review.id,
      verdict,
      detail: detail.trim(),
    });
  return (
    <section className="request-owner-review" aria-label="Your review">
      <p>{review.summary}</p>
      <p>
        Check the changes on the worker’s Mac against this tested snapshot.
        Later edits are outside this approval.
      </p>
      {review.revision && <small>Revision · {review.revision}</small>}
      <small>Snapshot · {review.snapshot}</small>
      {items.map(
        (item) =>
          item && (
            <div key={item.id}>
              <strong>
                {item.name} · {item.operation}
              </strong>
              <p>{item.evidence || item.result || item.summary}</p>
              {item.stepEvidence?.map((step) => (
                <p key={step.id}>
                  {work.brief?.steps?.find((row) => row.id === step.id)
                    ?.label || step.id}{" "}
                  · {step.evidence}
                </p>
              ))}
            </div>
          ),
      )}
      {!complete && <p role="alert">Changes or test results are missing.</p>}
      <Textarea
        label="Review feedback"
        rows={2}
        maxLength={2000}
        value={detail}
        disabled={disabled}
        onChange={(event) => setDetail(event.target.value)}
      />
      <label>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled || !complete}
          onChange={(e) => setChecked(e.target.checked)}
        />{" "}
        I reviewed these changes and test results
      </label>
      <div className="request-actions">
        <Button
          variant="primary"
          disabled={disabled || !complete || !checked}
          onClick={() => submit("approved")}
        >
          Approve changes
        </Button>
        <Button
          disabled={disabled || !detail.trim()}
          onClick={() => submit("changes")}
        >
          Request changes
        </Button>
      </div>
    </section>
  );
}
