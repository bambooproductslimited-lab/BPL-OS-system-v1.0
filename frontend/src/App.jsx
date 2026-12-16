import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import ProtectedRoute from './auth/ProtectedRoute';
import AppShell from './layout/AppShell';
import { ALL_NAV_ITEMS } from './layout/navModel';
import LoginPage from './pages/LoginPage';
import KioskPage from './pages/KioskPage';
import MyJobsPage from './pages/MyJobsPage';
import StaffPage from './pages/StaffPage';
import PurchaseOrdersPage from './pages/PurchaseOrdersPage';
import DashboardPage from './pages/DashboardPage';
import LeavePage from './pages/LeavePage';
import LeaveTypesPage from './pages/LeaveTypesPage';
import EmployeesPage from './pages/EmployeesPage';
import DepartmentsPage from './pages/DepartmentsPage';
import AttendancePage from './pages/AttendancePage';
import MySpacePage from './pages/MySpacePage';
import WorkOrdersPage, { MaintenancePage, MarketingWorkOrdersPage } from './pages/WorkOrdersPage';
import ProjectsPage from './pages/ProjectsPage';
import AnnouncementsPage from './pages/AnnouncementsPage';
import DocumentsPage from './pages/DocumentsPage';
import MessagesPage from './pages/MessagesPage';
import SuppliersPage from './pages/SuppliersPage';
import InventoryPage from './pages/InventoryPage';
import StockSheetPage from './pages/StockSheetPage';
import StockSummaryPage from './pages/StockSummaryPage';
import RemindersPage from './pages/RemindersPage';
import AssetsPage from './pages/AssetsPage';
import WaybillsPage from './pages/WaybillsPage';
import ToolRoomPage from './pages/ToolRoomPage';
import ItDevicesPage from './pages/ItDevicesPage';
import RestaurantsPage from './pages/RestaurantsPage';
import RestaurantCrmPage from './pages/RestaurantCrmPage';
import RestaurantPosPage from './pages/RestaurantPosPage';
import KdsPage from './pages/KdsPage';
import CustomerDisplay from './pages/CustomerDisplay';
import SelfOrderPage from './pages/SelfOrderPage';
import ReadyBoardPage from './pages/ReadyBoardPage';
import MenuBoardPage from './pages/MenuBoardPage';
import OwnerPage from './pages/OwnerPage';
import BillsPage from './pages/BillsPage';
import StatementsPage from './pages/StatementsPage';
import CashFlowPage from './pages/CashFlowPage';
import AdvancesPage from './pages/AdvancesPage';
import VehiclesPage from './pages/VehiclesPage';
import BankPage from './pages/BankPage';
import BudgetsPage from './pages/BudgetsPage';
import ReviewsPage from './pages/ReviewsPage';
import RecruitmentPage from './pages/RecruitmentPage';
import TrainingPage from './pages/TrainingPage';
import OnboardingPage from './pages/OnboardingPage';
import SafetyPage from './pages/SafetyPage';
import DisciplinePage from './pages/DisciplinePage';
import QualityPage from './pages/QualityPage';
import VoicePage from './pages/VoicePage';
import GoalsPage from './pages/GoalsPage';
import PpePage from './pages/PpePage';
import LicencesPage from './pages/LicencesPage';
import KilnsPage from './pages/KilnsPage';
import BomPage from './pages/BomPage';
import ScorecardsPage from './pages/ScorecardsPage';
import PoliciesPage from './pages/PoliciesPage';
import ProductionJobsPage from './pages/ProductionJobsPage';
import OutgrowersPage from './pages/OutgrowersPage';
import PowerPage from './pages/PowerPage';
import RfqPage from './pages/RfqPage';
import ManagementReportPage from './pages/ManagementReportPage';
import OvertimePage from './pages/OvertimePage';
import AgreementsPage from './pages/AgreementsPage';
import StaffCardsPage from './pages/StaffCardsPage';
import WarrantyPage from './pages/WarrantyPage';
import ExportsPage from './pages/ExportsPage';
import ReturnsPage from './pages/ReturnsPage';
import DepreciationPage from './pages/DepreciationPage';
import VisitorsPage from './pages/VisitorsPage';
import VisitPassPage from './pages/VisitPassPage';
import JobsPage from './pages/JobsPage';
import ReportProblemPage from './pages/ReportProblemPage';
import ProductionPage from './pages/ProductionPage';
import ProcurementPage from './pages/ProcurementPage';
import ApprovalsPage from './pages/ApprovalsPage';
import ExpensesPage from './pages/ExpensesPage';
import ReportsPage from './pages/ReportsPage';
import FinancialReportsPage from './pages/FinancialReportsPage';
import FinanceDashboardPage from './pages/FinanceDashboardPage';
import ExpenseSheetsPage from './pages/expenseSheets/ExpenseSheetsPage';
import PayrollPage from './pages/PayrollPage';
import CustomersPage from './pages/CustomersPage';
import CatalogPage from './pages/CatalogPage';
import EstimatesPage from './pages/EstimatesPage';
import ShiftBoardPage from './pages/ShiftBoardPage';
import AttendanceRegisterPage from './pages/AttendanceRegisterPage';
import QuotationsPage from './pages/QuotationsPage';
import InvoicesPage from './pages/InvoicesPage';
import PaymentsPage from './pages/PaymentsPage';
import ReceiptsPage from './pages/ReceiptsPage';
import QIOverviewPage from './pages/QIOverviewPage';
import BillingSettingsPage from './pages/BillingSettingsPage';
import MarketingDashboardPage from './pages/MarketingDashboardPage';
import SocialTrackerPage from './pages/SocialTrackerPage';
import SalesOrdersPage from './pages/SalesOrdersPage';
import RolesPage from './pages/RolesPage';
import UsersPage from './pages/UsersPage';
import AuditPage from './pages/AuditPage';
import CompanySettingsPage from './pages/CompanySettingsPage';
import IntegrationsPage from './pages/IntegrationsPage';
import AssistantPage from './pages/AssistantPage';
import PlaceholderPage from './pages/PlaceholderPage';
import PokiDashboardPage from './pages/PokiDashboardPage';
import PokiUnitPage from './pages/PokiUnitPage';
import FinanceHomePage from './pages/FinanceHomePage';
import PokiPropertiesPage from './pages/PokiPropertiesPage';
import PokiTenantsPage from './pages/PokiTenantsPage';
import PokiBookingsPage from './pages/PokiBookingsPage';
import PokiEstimatesPage from './pages/PokiEstimatesPage';
import PokiBillingPage from './pages/PokiBillingPage';
import PokiMaintenancePage from './pages/PokiMaintenancePage';
import SharePage from './pages/SharePage';
import StatementPage from './pages/StatementPage';
import ShopPage from './pages/ShopPage';
import ShopOrdersPage from './pages/ShopOrdersPage';
import VisitsPage from './pages/VisitsPage';
import BookPage from './pages/BookPage';
import AppointmentsPage from './pages/AppointmentsPage';
import PaymentLinksPage from './pages/PaymentLinksPage';
import ContractsPage from './pages/ContractsPage';
import PayPage from './pages/PayPage';
import ContractPage from './pages/ContractPage';
import ShopOrderPage from './pages/ShopOrderPage';
import ShopServicePage from './pages/ShopServicePage';
import PortalPage from './pages/PortalPage';
import MeetPage from './pages/MeetPage';
import FaceEnrollPage from './pages/FaceEnrollPage';
import CrmOverviewPage from './pages/crm/CrmOverviewPage';
import CrmBoardPage from './pages/crm/CrmBoardPage';
import CrmLeadsPage from './pages/crm/CrmLeadsPage';
import CrmVisitsPage from './pages/crm/CrmVisitsPage';
import CrmCommissionsPage from './pages/crm/CrmCommissionsPage';
import { CrmCustomersHub, CrmInboxHub } from './pages/crm/CrmTabs';
import CrmHealthPage from './pages/crm/CrmHealthPage';
import CrmMarketingPage from './pages/crm/CrmMarketingPage';
import MkHomePage from './pages/marketing/MkHomePage';
import MkCampaignsPage from './pages/marketing/MkCampaignsPage';
import MkCalendarPage from './pages/marketing/MkCalendarPage';
import MkRequestsPage from './pages/marketing/MkRequestsPage';
import CrmRoutePage from './pages/crm/CrmRoutePage';
import ProductSheetPage from './pages/ProductSheetPage';
import MkBudgetPage from './pages/marketing/MkBudgetPage';
import MkEventsPage from './pages/marketing/MkEventsPage';
import MkPromotionsPage from './pages/marketing/MkPromotionsPage';
import MkAudiencesPage from './pages/marketing/MkAudiencesPage';
import MkBrandPage from './pages/marketing/MkBrandPage';
import MkMarketPage from './pages/marketing/MkMarketPage';

// The delivery screen and a rider's page (/delivery/r/<link>), as on
// delivery.starbartema.com: loaded when opened, so the map stays out of the OS.
const DeliverySite = lazy(() => import('./pages/delivery/DeliverySite'));

// Every nav item gets a route so the shell is fully navigable now — screens
// not yet built render a placeholder rather than a dead link, matching the
// intended full nav structure (see layout/navModel.js). Built once at
// module scope so route elements stay referentially stable across renders.
const BUILT_SCREENS = {
  dashboard: DashboardPage, leave: LeavePage, leavetypes: LeaveTypesPage, people: EmployeesPage, departments: DepartmentsPage, attendance: AttendancePage,
  myspace: MySpacePage, tasks: WorkOrdersPage, maintenance: MaintenancePage, 'marketing-wo': MarketingWorkOrdersPage, projects: ProjectsPage, announcements: AnnouncementsPage,
  documents: DocumentsPage, messages: MessagesPage, suppliers: SuppliersPage, inventory: InventoryPage, stocksheet: StockSheetPage, stocksummary: StockSummaryPage, reminders: RemindersPage,
  assets: AssetsPage, waybills: WaybillsPage, toolroom: ToolRoomPage, itdevices: ItDevicesPage, restaurant: RestaurantsPage, restaurantcrm: RestaurantCrmPage, owner: OwnerPage, bills: BillsPage, statements: StatementsPage, cashflow: CashFlowPage, advances: AdvancesPage, vehicles: VehiclesPage, bank: BankPage, budgets: BudgetsPage, reviews: ReviewsPage, recruitment: RecruitmentPage, training: TrainingPage, onboarding: OnboardingPage, 'shift-board': ShiftBoardPage, 'attendance-register': AttendanceRegisterPage, safety: SafetyPage, discipline: DisciplinePage, quality: QualityPage, voice: VoicePage, goals: GoalsPage, ppe: PpePage, licences: LicencesPage, kilns: KilnsPage, bom: BomPage, scorecards: ScorecardsPage, policies: PoliciesPage, 'production-jobs': ProductionJobsPage, outgrowers: OutgrowersPage, power: PowerPage, rfqs: RfqPage, 'monthly-report': ManagementReportPage, overtime: OvertimePage, agreements: AgreementsPage, 'id-cards': StaffCardsPage, warranty: WarrantyPage, exports: ExportsPage, returns: ReturnsPage, depreciation: DepreciationPage, visitors: VisitorsPage, 'report-problem': ReportProblemPage, 'purchase-orders': PurchaseOrdersPage, production: ProductionPage, procurement: ProcurementPage, approvals: ApprovalsPage,
  expenses: ExpensesPage, expensesheets: ExpenseSheetsPage, reports: ReportsPage, financialreports: FinancialReportsPage, financedash: FinanceDashboardPage, financehome: FinanceHomePage, payroll: PayrollPage, customers: CustomersPage,
  catalog: CatalogPage, shoporders: ShopOrdersPage, bplvisits: VisitsPage, paymentlinks: PaymentLinksPage, contracts: ContractsPage, estimates: EstimatesPage, quotations: QuotationsPage, invoices: InvoicesPage,
  payments: PaymentsPage, receipts: ReceiptsPage, qioverview: QIOverviewPage, billingsettings: BillingSettingsPage,
  marketing: MarketingDashboardPage, socialtracker: SocialTrackerPage, salesorders: SalesOrdersPage, roles: RolesPage, users: UsersPage,
  audit: AuditPage, settings: CompanySettingsPage, integrations: IntegrationsPage, assistant: AssistantPage,
  pokidash: PokiDashboardPage, pokiunit: PokiUnitPage, pokiproperties: PokiPropertiesPage, pokitenants: PokiTenantsPage,
  pokibookings: PokiBookingsPage, pokiestimates: PokiEstimatesPage, pokibilling: PokiBillingPage, pokimaintenance: PokiMaintenancePage,
  crm: CrmOverviewPage, crmboard: CrmBoardPage, crmleads: CrmLeadsPage, crmvisits: CrmVisitsPage, crmcommissions: CrmCommissionsPage, appointments: AppointmentsPage,
  crmcustomers: CrmCustomersHub, crminbox: CrmInboxHub, crmhealth: CrmHealthPage, crmmarketing: CrmMarketingPage, crmroute: CrmRoutePage,
  mkhome: MkHomePage, mkcampaigns: MkCampaignsPage, mkcalendar: MkCalendarPage, mkrequests: MkRequestsPage, mkbudget: MkBudgetPage, mkevents: MkEventsPage, mkpromotions: MkPromotionsPage, mkaudiences: MkAudiencesPage, mkbrand: MkBrandPage, mkmarket: MkMarketPage
};
const SCREEN_ROUTES = ALL_NAV_ITEMS.map((item) => {
  const Screen = BUILT_SCREENS[item.key];
  return { key: item.key, element: Screen ? <Screen /> : <PlaceholderPage title={item.label} /> };
});

function MovedToTab({ to, tab }) {
  const { search } = useLocation();
  const p = new URLSearchParams(search);
  p.set('tab', tab);
  return <Navigate to={'/' + to + '?' + p.toString()} replace />;
}

// Old notifications of the online shop link to /shop-orders.
function MovedTo({ to }) {
  const { search } = useLocation();
  return <Navigate to={'/' + to + search} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/kiosk" element={<KioskPage />} />
      <Route path="/myjobs" element={<MyJobsPage />} />
      <Route path="/staff" element={<StaffPage />} />
      <Route path="/pos" element={<RestaurantPosPage />} />
      <Route path="/kds" element={<KdsPage />} />
      <Route path="/customer-display" element={<CustomerDisplay />} />
      <Route path="/self-order" element={<SelfOrderPage />} />
      <Route path="/ready-board" element={<ReadyBoardPage />} />
      <Route path="/menu-board" element={<MenuBoardPage />} />
      <Route path="/delivery/*" element={<Suspense fallback={null}><DeliverySite /></Suspense>} />
      <Route path="/share/:token" element={<SharePage />} />
      <Route path="/shop" element={<ShopPage />} />
      <Route path="/book" element={<BookPage />} />
      <Route path="/book/:token" element={<BookPage />} />
      <Route path="/pay/:token" element={<PayPage />} />
      <Route path="/c/:token" element={<ContractPage />} />
      <Route path="/o/:token" element={<ShopOrderPage />} />
      <Route path="/s/:token" element={<ShopServicePage />} />
      <Route path="/statement/:token" element={<StatementPage />} />
      <Route path="/jobs" element={<JobsPage />} />
      <Route path="/jobs/:slug" element={<JobsPage />} />
      <Route path="/visit/:code" element={<VisitPassPage />} />
      <Route path="/account" element={<PortalPage />} />
      <Route path="/p/:token" element={<ProductSheetPage />} />
      <Route path="/meet/:token" element={<MeetPage />} />
      <Route path="/enroll-face/:token" element={<FaceEnrollPage />} />

      <Route element={<ProtectedRoute />}>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          {SCREEN_ROUTES.map((route) => (
            <Route key={route.key} path={route.key} element={route.element} />
          ))}
          {/* Pages now a tab of another (pages/crm/CrmTabs.jsx): old links and
              notifications still land on them. */}
          <Route path="crmprospects" element={<MovedToTab to="crmcustomers" tab="prospects" />} />
          <Route path="crmfollowups" element={<MovedToTab to="crminbox" tab="followups" />} />
          <Route path="shop-orders" element={<MovedTo to="shoporders" />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>
      </Route>
    </Routes>
  );
}
