CREATE TABLE formula_products (
    id UUID PRIMARY KEY,
    family_id UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    can_weight_g NUMERIC(10, 3) NOT NULL CHECK (can_weight_g > 0),
    scoop_weight_g NUMERIC(10, 3) NOT NULL CHECK (scoop_weight_g > 0),
    water_ml_per_scoop INTEGER NOT NULL CHECK (water_ml_per_scoop > 0),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE formula_cans (
    id UUID PRIMARY KEY,
    family_id UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    product_id UUID NOT NULL REFERENCES formula_products(id),
    started_at TIMESTAMP WITH TIME ZONE NOT NULL,
    starting_weight_g NUMERIC(10, 3) NOT NULL CHECK (starting_weight_g > 0),
    closed_at TIMESTAMP WITH TIME ZONE,
    created_by_user_id UUID REFERENCES users(id),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE formula_inventory_adjustments (
    id UUID PRIMARY KEY,
    formula_can_id UUID NOT NULL REFERENCES formula_cans(id) ON DELETE CASCADE,
    delta_g NUMERIC(10, 3) NOT NULL,
    reason VARCHAR(200) NOT NULL,
    created_by_user_id UUID REFERENCES users(id),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

ALTER TABLE feeding_events ADD COLUMN burped BOOLEAN;
ALTER TABLE feeding_events ADD COLUMN formula_can_id UUID REFERENCES formula_cans(id) ON DELETE SET NULL;
ALTER TABLE feeding_events ADD COLUMN estimated_powder_used_g NUMERIC(10, 3);

CREATE TABLE health_records (
    id UUID PRIMARY KEY,
    family_id UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    child_id UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
    record_type VARCHAR(20) NOT NULL CHECK (record_type IN ('TEMPERATURE', 'MEDICATION', 'SYMPTOM')),
    occurred_at TIMESTAMP WITH TIME ZONE NOT NULL,
    temperature_c NUMERIC(4, 1),
    temperature_site VARCHAR(20),
    medication_name VARCHAR(100),
    dose NUMERIC(10, 3),
    dose_unit VARCHAR(20),
    symptom_category VARCHAR(100),
    memo VARCHAR(1000),
    created_by_user_id UUID REFERENCES users(id),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE growth_measurements (
    id UUID PRIMARY KEY,
    family_id UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    child_id UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
    measured_on DATE NOT NULL,
    weight_kg NUMERIC(6, 3),
    height_cm NUMERIC(6, 2),
    head_circumference_cm NUMERIC(6, 2),
    created_by_user_id UUID REFERENCES users(id),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT ck_growth_has_measurement CHECK (
        weight_kg IS NOT NULL OR height_cm IS NOT NULL OR head_circumference_cm IS NOT NULL
    )
);

CREATE INDEX idx_formula_products_family ON formula_products(family_id);
CREATE INDEX idx_formula_cans_family_started ON formula_cans(family_id, started_at DESC);
CREATE INDEX idx_formula_adjustments_can ON formula_inventory_adjustments(formula_can_id);
CREATE INDEX idx_health_records_family_child_time ON health_records(family_id, child_id, occurred_at DESC);
CREATE INDEX idx_growth_family_child_date ON growth_measurements(family_id, child_id, measured_on DESC);
