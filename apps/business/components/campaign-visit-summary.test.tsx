import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { CampaignVisitSummary } from "./campaign-visit-summary";

test("shows observed guests instead of calling them additional buyers", () => {
 render(<CampaignVisitSummary channel="telegram" days={7} visits={{ accepted: 128, guests: 19, visits: 24 }} />);
 expect(screen.getByText("19")).toBeInTheDocument();
 expect(screen.getByText("128")).toBeInTheDocument();
 expect(screen.getByText(/не доказывает/)).toBeInTheDocument();
 expect(screen.queryByText(/Открыли|ROI|дополнительных покупателей/)).not.toBeInTheDocument();
});
test("does not substitute zero for missing data", () => {
 render(<CampaignVisitSummary days={7} />);
 expect(screen.getByText("Данные о визитах пока недоступны")).toBeInTheDocument();
 expect(screen.queryByText("0")).not.toBeInTheDocument();
});
test("keeps Mailpit separate from real sends", () => {
 render(<CampaignVisitSummary channel="email" testMode days={7} visits={{ accepted: 128, guests: 19, visits: 24 }} />);
 expect(screen.getByText(/Mailpit/)).toBeInTheDocument();
 expect(screen.queryByText("19")).not.toBeInTheDocument();
});
test("does not claim there was an observation period without accepted sends", () => {
 render(<CampaignVisitSummary days={7} visits={{ accepted: 0, guests: 0, visits: 0 }} />);
 expect(screen.getByText("Нет принятых отправок")).toBeInTheDocument();
});
