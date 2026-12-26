-- Our own copy of truck parkings, rest areas and industrial zones (OSM).
CREATE TABLE "RoadPlace" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'OSM',
    "kind" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "name" TEXT,
    "capacity" INTEGER,
    "fee" BOOLEAN,
    "guarded" BOOLEAN,
    "amenities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "openingHours" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoadPlace_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RoadPlace_kind_lat_lng_idx" ON "RoadPlace"("kind", "lat", "lng");
CREATE INDEX "RoadPlace_source_country_kind_idx" ON "RoadPlace"("source", "country", "kind");

-- Same lockdown as the other tables (see enable_row_level_security).
ALTER TABLE "RoadPlace" ENABLE ROW LEVEL SECURITY;
