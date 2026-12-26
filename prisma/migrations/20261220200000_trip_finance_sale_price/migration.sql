-- Sale price of a trip (what the client pays; subcontracted trips). Nullable, no data change.
ALTER TABLE "TripFinance" ADD COLUMN "salePrice" DECIMAL(12,2);
