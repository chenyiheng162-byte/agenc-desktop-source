import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JobRating, PUBLIC_REVIEW_LINE } from "./JobRating.js";

describe("the review row on a paid job", () => {
  const html = renderToStaticMarkup(createElement(JobRating, { onReview: () => {} }));

  it("is one small button until the buyer asks for it", () => {
    expect(html).toContain(">Leave a review<");
    expect(html).toContain('class="market-button"');
    expect(html).not.toMatch(/<form|<textarea|<select|Public review|Review stars|Sign and publish/);
  });

  it("shows nothing to publish once a review exists, or when none can be left", () => {
    const done = renderToStaticMarkup(createElement(JobRating, { onReview: () => {}, review: { stars: 4, text: "Good.", creator: "A" } }));
    expect(done).toContain("Verified creator review by A: 4 of 5.");
    expect(done).not.toContain("Leave a review");
    expect(renderToStaticMarkup(createElement(JobRating, {}))).not.toContain("Leave a review");
  });

  it("says before publishing that the review is public, and signs and publishes with the same request as before", () => {
    const source = readFileSync("src/renderer/src/components/market/JobRating.tsx", "utf8");
    expect(PUBLIC_REVIEW_LINE).toBe("Your review is public. Market signs it with the address that paid and publishes it.");
    expect(source).toContain("{PUBLIC_REVIEW_LINE}");
    expect(source).toContain("Sign and publish creator review");
    expect(source).toContain("onReview(stars, text.trim())");
    // The line comes before the button that publishes.
    expect(source.indexOf("{PUBLIC_REVIEW_LINE}")).toBeLessThan(source.indexOf("Sign and publish creator review"));
    // The call behind it is untouched.
    const panels = readFileSync("src/renderer/src/components/market/ConnectedJobPanels.tsx", "utf8");
    expect(panels).toContain('call("jobs.publishReview", { jobId: job.id, stars, text })');
  });
});
