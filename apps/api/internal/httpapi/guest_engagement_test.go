package httpapi

import "testing"

func TestCanonicalLoyaltyState(t *testing.T) {
	stamp := canonicalLoyaltyState(map[string]any{"loyaltyMode": "stamps", "stampsTarget": float64(6), "stampReward": "Чистка"}, 20, 1, 20)
	if stamp["remaining"] != 5 || stamp["progress"] != 1 || stamp["rewardTitle"] != "Чистка" {
		t.Fatalf("unexpected stamp state: %#v", stamp)
	}
	eligible := canonicalLoyaltyState(map[string]any{"loyaltyMode": "stamps", "stampsTarget": float64(6)}, 20, 6, 20)
	if eligible["eligible"] != true || eligible["remaining"] != 0 {
		t.Fatalf("completed card is not eligible: %#v", eligible)
	}
	discount := canonicalLoyaltyState(map[string]any{"loyaltyMode": "discount", "discountStart": float64(3), "discountStep": float64(2), "discountMax": float64(15), "visitsPerStep": float64(3)}, 0, 9, 0)
	if discount["discountPercent"] != 9 {
		t.Fatalf("unexpected discount state: %#v", discount)
	}
}

func TestCanonicalLoyaltyStateStartsNextBoundStampCycleAfterRedemption(t *testing.T) {
	available := canonicalLoyaltyState(
		map[string]any{"loyaltyMode": "stamps", "stampsTarget": float64(6), "stampReward": "Кофе"},
		0, 6, 0, stampCycleState{Bound: true, RewardAvailable: true},
	)
	if available["eligible"] != true || available["progress"] != 6 || available["remaining"] != 0 {
		t.Fatalf("available reward must keep the completed cycle visible: %#v", available)
	}

	redeemed := canonicalLoyaltyState(
		map[string]any{"loyaltyMode": "stamps", "stampsTarget": float64(6), "stampReward": "Кофе"},
		0, 6, 0, stampCycleState{Bound: true, RewardAvailable: false},
	)
	if redeemed["eligible"] != false || redeemed["progress"] != 0 || redeemed["remaining"] != 6 || redeemed["completedCycles"] != 1 {
		t.Fatalf("redeemed reward must start a fresh cycle: %#v", redeemed)
	}
}
