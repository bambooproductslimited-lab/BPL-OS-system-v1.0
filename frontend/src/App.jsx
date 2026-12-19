import { Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import ProtectedRoute from './auth/ProtectedRoute';
import AppShell from './layout/AppShell';
import { ALL_NAV_ITEMS } from './layout/navModel';
import { lazyPage } from './lib/lazyPage';
import PageLoading from './components/PageLoading';
import LoginPage from './pages/LoginPage';
const KioskPage = lazyPage(() => import('./pages/KioskPage'));
const MyJobsPage = lazyPage(() => import('./pages/MyJobsPage'));
const StaffPage = lazyPage(() => import('./pages/StaffPage'));
const PurchaseOrdersPage = lazyPage(() => import('./pages/PurchaseOrdersPage'));
const DashboardPage = lazyPage(() => import('./pages/DashboardPage'));
const LeavePage = lazyPage(() => import('./pages/LeavePage'));
const LeaveTypesPage = lazyPage(() => import('./pages/LeaveTypesPage'));
const EmployeesPage = lazyPage(() => import('./pages/EmployeesPage'));
const DepartmentsPage = lazyPage(() => import('./pages/DepartmentsPage'));
const AttendancePage = lazyPage(() => import('./pages/AttendancePage'));
const MySpacePage = lazyPage(() => import('./pages/MySpacePage'));
const WorkOrdersPage = lazyPage(() => import('./pages/WorkOrdersPage'));
const MaintenancePage = lazyPage(() => import('./pages/WorkOrdersPage').then((m) => ({ default: m.MaintenancePage })));
const AllWorkOrdersPage = lazyPage(() => import('./pages/AllWorkOrdersPage'));
const MarketingWorkOrdersPage = lazyPage(() => import('./pages/WorkOrdersPage').then((m) => ({ default: m.MarketingWorkOrdersPage })));
const ProjectsPage = lazyPage(() => import('./pages/ProjectsPage'));
const AnnouncementsPage = lazyPage(() => import('./pages/AnnouncementsPage'));
const DocumentsPage = lazyPage(() => import('./pages/DocumentsPage'));
const MessagesPage = lazyPage(() => import('./pages/MessagesPage'));
const SuppliersPage = lazyPage(() => import('./pages/SuppliersPage'));
const InventoryPage = lazyPage(() => import('./pages/InventoryPage'));
const StockSheetPage = lazyPage(() => import('./pages/StockSheetPage'));
const StockSummaryPage = lazyPage(() => import('./pages/StockSummaryPage'));
const RemindersPage = lazyPage(() => import('./pages/RemindersPage'));
const AssetsPage = lazyPage(() => import('./pages/AssetsPage'));
const WaybillsPage = lazyPage(() => import('./pages/WaybillsPage'));
const ToolRoomPage = lazyPage(() => import('./pages/ToolRoomPage'));
const ItDevicesPage = lazyPage(() => import('./pages/ItDevicesPage'));
const RestaurantsPage = lazyPage(() => import('./pages/RestaurantsPage'));
const RestaurantCrmPage = lazyPage(() => import('./pages/RestaurantCrmPage'));
const RestaurantPosPage = lazyPage(() => import('./pages/RestaurantPosPage'));
const KdsPage = lazyPage(() => import('./pages/KdsPage'));
const CustomerDisplay = lazyPage(() => import('./pages/CustomerDisplay'));
const SelfOrderPage = lazyPage(() => import('./pages/SelfOrderPage'));
const ReadyBoardPage = lazyPage(() => import('./pages/ReadyBoardPage'));
const MenuBoardPage = lazyPage(() => import('./pages/MenuBoardPage'));
const OwnerPage = lazyPage(() => import('./pages/OwnerPage'));
const BillsPage = lazyPage(() => import('./pages/BillsPage'));
const StatementsPage = lazyPage(() => import('./pages/StatementsPage'));
const CashFlowPage = lazyPage(() => import('./pages/CashFlowPage'));
const AdvancesPage = lazyPage(() => import('./pages/AdvancesPage'));
const VehiclesPage = lazyPage(() => import('./pages/VehiclesPage'));
const BankPage = lazyPage(() => import('./pages/BankPage'));
const BudgetsPage = lazyPage(() => import('./pages/BudgetsPage'));
const ReviewsPage = lazyPage(() => import('./pages/ReviewsPage'));
const RecruitmentPage = lazyPage(() => import('./pages/RecruitmentPage'));
const TrainingPage = lazyPage(() => import('./pages/TrainingPage'));
const OnboardingPage = lazyPage(() => import('./pages/OnboardingPage'));
const SafetyPage = lazyPage(() => import('./pages/SafetyPage'));
const DisciplinePage = lazyPage(() => import('./pages/DisciplinePage'));
const QualityPage = lazyPage(() => import('./pages/QualityPage'));
const VoicePage = lazyPage(() => import('./pages/VoicePage'));
const GoalsPage = lazyPage(() => import('./pages/GoalsPage'));
const PpePage = lazyPage(() => import('./pages/PpePage'));
const LicencesPage = lazyPage(() => import('./pages/LicencesPage'));
const KilnsPage = lazyPage(() => import('./pages/KilnsPage'));
const BomPage = lazyPage(() => import('./pages/BomPage'));
const ScorecardsPage = lazyPage(() => import('./pages/ScorecardsPage'));
const PoliciesPage = lazyPage(() => import('./pages/PoliciesPage'));
const ProductionJobsPage = lazyPage(() => import('./pages/ProductionJobsPage'));
const OutgrowersPage = lazyPage(() => import('./pages/OutgrowersPage'));
const PowerPage = lazyPage(() => import('./pages/PowerPage'));
const RfqPage = lazyPage(() => import('./pages/RfqPage'));
const ManagementReportPage = lazyPage(() => import('./pages/ManagementReportPage'));
const OvertimePage = lazyPage(() => import('./pages/OvertimePage'));
const AgreementsPage = lazyPage(() => import('./pages/AgreementsPage'));
const StaffCardsPage = lazyPage(() => import('./pages/StaffCardsPage'));
const WarrantyPage = lazyPage(() => import('./pages/WarrantyPage'));
const ExportsPage = lazyPage(() => import('./pages/ExportsPage'));
const ReturnsPage = lazyPage(() => import('./pages/ReturnsPage'));
const DepreciationPage = lazyPage(() => import('./pages/DepreciationPage'));
const VisitorsPage = lazyPage(() => import('./pages/VisitorsPage'));
const VisitPassPage = lazyPage(() => import('./pages/VisitPassPage'));
const JobsPage = lazyPage(() => import('./pages/JobsPage'));
const ReportProblemPage = lazyPage(() => import('./pages/ReportProblemPage'));
const ProductionPage = lazyPage(() => import('./pages/ProductionPage'));
const ProcurementPage = lazyPage(() => import('./pages/ProcurementPage'));
const ApprovalsPage = lazyPage(() => import('./pages/ApprovalsPage'));
const ExpensesPage = lazyPage(() => import('./pages/ExpensesPage'));
const ReportsPage = lazyPage(() => import('./pages/ReportsPage'));
const FinancialReportsPage = lazyPage(() => import('./pages/FinancialReportsPage'));
const FinanceDashboardPage = lazyPage(() => import('./pages/FinanceDashboardPage'));
const ExpenseSheetsPage = lazyPage(() => import('./pages/expenseSheets/ExpenseSheetsPage'));
const PayrollPage = lazyPage(() => import('./pages/PayrollPage'));
const CustomersPage = lazyPage(() => import('./pages/CustomersPage'));
const CatalogPage = lazyPage(() => import('./pages/CatalogPage'));
const EstimatesPage = lazyPage(() => import('./pages/EstimatesPage'));
const ShiftBoardPage = lazyPage(() => import('./pages/ShiftBoardPage'));
const AttendanceRegisterPage = lazyPage(() => import('./pages/AttendanceRegisterPage'));
const QuotationsPage = lazyPage(() => import('./pages/QuotationsPage'));
const InvoicesPage = lazyPage(() => import('./pages/InvoicesPage'));
const PaymentsPage = lazyPage(() => import('./pages/PaymentsPage'));
const ReceiptsPage = lazyPage(() => import('./pages/ReceiptsPage'));
const QIOverviewPage = lazyPage(() => import('./pages/QIOverviewPage'));
const BillingSettingsPage = lazyPage(() => import('./pages/BillingSettingsPage'));
const MarketingDashboardPage = lazyPage(() => import('./pages/MarketingDashboardPage'));
const SocialTrackerPage = lazyPage(() => import('./pages/SocialTrackerPage'));
const SalesOrdersPage = lazyPage(() => import('./pages/SalesOrdersPage'));
const RolesPage = lazyPage(() => import('./pages/RolesPage'));
const UsersPage = lazyPage(() => import('./pages/UsersPage'));
const AuditPage = lazyPage(() => import('./pages/AuditPage'));
const CompanySettingsPage = lazyPage(() => import('./pages/CompanySettingsPage'));
const IntegrationsPage = lazyPage(() => import('./pages/IntegrationsPage'));
const AssistantPage = lazyPage(() => import('./pages/AssistantPage'));
import PlaceholderPage from './pages/PlaceholderPage';
const PokiDashboardPage = lazyPage(() => import('./pages/PokiDashboardPage'));
const PokiUnitPage = lazyPage(() => import('./pages/PokiUnitPage'));
const FinanceHomePage = lazyPage(() => import('./pages/FinanceHomePage'));
const PokiPropertiesPage = lazyPage(() => import('./pages/PokiPropertiesPage'));
const PokiTenantsPage = lazyPage(() => import('./pages/PokiTenantsPage'));
const PokiBookingsPage = lazyPage(() => import('./pages/PokiBookingsPage'));
const PokiEstimatesPage = lazyPage(() => import('./pages/PokiEstimatesPage'));
const PokiBillingPage = lazyPage(() => import('./pages/PokiBillingPage'));
const PokiMaintenancePage = lazyPage(() => import('./pages/PokiMaintenancePage'));
const SharePage = lazyPage(() => import('./pages/SharePage'));
const StatementPage = lazyPage(() => import('./pages/StatementPage'));
const ShopPage = lazyPage(() => import('./pages/ShopPage'));
const ShopOrdersPage = lazyPage(() => import('./pages/ShopOrdersPage'));
const VisitsPage = lazyPage(() => import('./pages/VisitsPage'));
const BookPage = lazyPage(() => import('./pages/BookPage'));
const AppointmentsPage = lazyPage(() => import('./pages/AppointmentsPage'));
const PaymentLinksPage = lazyPage(() => import('./pages/PaymentLinksPage'));
const ContractsPage = lazyPage(() => import('./pages/ContractsPage'));
const PayPage = lazyPage(() => import('./pages/PayPage'));
const ContractPage = lazyPage(() => import('./pages/ContractPage'));
const ShopOrderPage = lazyPage(() => import('./pages/ShopOrderPage'));
const ShopServicePage = lazyPage(() => import('./pages/ShopServicePage'));
const PortalPage = lazyPage(() => import('./pages/PortalPage'));
const MeetPage = lazyPage(() => import('./pages/MeetPage'));
const FaceEnrollPage = lazyPage(() => import('./pages/FaceEnrollPage'));
const CrmOverviewPage = lazyPage(() => import('./pages/crm/CrmOverviewPage'));
const CrmBoardPage = lazyPage(() => import('./pages/crm/CrmBoardPage'));
const CrmLeadsPage = lazyPage(() => import('./pages/crm/CrmLeadsPage'));
const CrmVisitsPage = lazyPage(() => import('./pages/crm/CrmVisitsPage'));
const CrmCommissionsPage = lazyPage(() => import('./pages/crm/CrmCommissionsPage'));
const CrmCustomersHub = lazyPage(() => import('./pages/crm/CrmTabs').then((m) => ({ default: m.CrmCustomersHub })));
const CrmInboxHub = lazyPage(() => import('./pages/crm/CrmTabs').then((m) => ({ default: m.CrmInboxHub })));
const CrmHealthPage = lazyPage(() => import('./pages/crm/CrmHealthPage'));
const CrmMarketingPage = lazyPage(() => import('./pages/crm/CrmMarketingPage'));
const MkHomePage = lazyPage(() => import('./pages/marketing/MkHomePage'));
const MkCampaignsPage = lazyPage(() => import('./pages/marketing/MkCampaignsPage'));
const MkCalendarPage = lazyPage(() => import('./pages/marketing/MkCalendarPage'));
const MkRequestsPage = lazyPage(() => import('./pages/marketing/MkRequestsPage'));
const CrmRoutePage = lazyPage(() => import('./pages/crm/CrmRoutePage'));
const ProductSheetPage = lazyPage(() => import('./pages/ProductSheetPage'));
const MkBudgetPage = lazyPage(() => import('./pages/marketing/MkBudgetPage'));
const MkEventsPage = lazyPage(() => import('./pages/marketing/MkEventsPage'));
const MkPromotionsPage = lazyPage(() => import('./pages/marketing/MkPromotionsPage'));
const MkAudiencesPage = lazyPage(() => import('./pages/marketing/MkAudiencesPage'));
const MkBrandPage = lazyPage(() => import('./pages/marketing/MkBrandPage'));
const MkMarketPage = lazyPage(() => import('./pages/marketing/MkMarketPage'));

// The delivery screen and a rider's page (/delivery/r/<link>), as on
// delivery.starbartema.com: loaded when opened, so the map stays out of the OS.
const DeliverySite = lazyPage(() => import('./pages/delivery/DeliverySite'));

// Every nav item gets a route so the shell is fully navigable now — screens
// not yet built render a placeholder rather than a dead link, matching the
// intended full nav structure (see layout/navModel.js). Built once at
// module scope so route elements stay referentially stable across renders.
const BUILT_SCREENS = {
  dashboard: DashboardPage, leave: LeavePage, leavetypes: LeaveTypesPage, people: EmployeesPage, departments: DepartmentsPage, attendance: AttendancePage,
  myspace: MySpacePage, tasks: WorkOrdersPage, maintenance: MaintenancePage, 'marketing-wo': MarketingWorkOrdersPage, 'work-orders': AllWorkOrdersPage, projects: ProjectsPage, announcements: AnnouncementsPage,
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
  // Each screen is downloaded when it is first opened (lib/lazyPage.js), so
  // a phone opening the OS fetches the shell and one page, not all of them.
  return (
    <Suspense fallback={<PageLoading />}>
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
      <Route path="/delivery/*" element={<DeliverySite />} />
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
    </Suspense>
  );
}
