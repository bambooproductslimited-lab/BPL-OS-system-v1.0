-- A share of a restaurant's sales as pay (salesShares.service.js), e.g. a
-- sushi chef paid 10% of the Japanese food sold: one restaurant (company),
-- its menu categories and/or single dishes, and the percent. Worked out on
-- each of the person's payslips for the pay run's dates (from starts_on,
-- if later): what those dishes sold for after discounts, less what was
-- refunded on them. The service charge, taxes added on top and tips are
-- not counted. Taxed with the basic (PAYE), not counted for SSNIT.
CREATE TABLE pay_sales_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT '',
  percent numeric(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
  categories text[] NOT NULL DEFAULT '{}',
  menu_item_ids uuid[] NOT NULL DEFAULT '{}',
  starts_on date NULL,
  active boolean NOT NULL DEFAULT true,
  created_by uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (cardinality(categories) > 0 OR cardinality(menu_item_ids) > 0)
);
CREATE INDEX idx_pay_sales_shares_employee ON pay_sales_shares (employee_id);

-- On the payslip: the amount, and how it was worked out (each share: the
-- restaurant, what was counted, the sales, the refunds and the percent).
ALTER TABLE payslips ADD COLUMN sales_share_pay numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE payslips ADD COLUMN sales_shares jsonb NULL;
