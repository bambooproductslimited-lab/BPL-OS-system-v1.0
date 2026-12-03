ALTER TABLE payslips DROP COLUMN IF EXISTS sales_shares;
ALTER TABLE payslips DROP COLUMN IF EXISTS sales_share_pay;
DROP TABLE IF EXISTS pay_sales_shares;
