import React, { createContext, useContext, useEffect, useState, useTransition, useMemo, useRef, useCallback } from 'react';
import {
  collection,
  db,
  doc,
  onSnapshot,
  query,
  where,
  setDoc,
  updateDoc,
  addDoc,
  getDoc,
  getDocs,
  orderBy,
  limit,
  deleteDoc,
  writeBatch,
  subscribeToCollectionBroadcast,
} from '../services/sqlRealtimeClient';
import { initializeAuthAndConnection, handleFirestoreError, OperationType, sanitizeFirestoreData } from '../services/firebase';
import { useAuth } from './AuthContext';
import { checkAndSeedInitialData, INITIAL_BRANCHES, INITIAL_MENU_ITEMS, INITIAL_CATEGORIES } from '../services/dbSeed';
import type { AppView } from '../components/layout/AppLayout';
import {
  ACTIVE_COMANDA_STATUSES,
  STARTUP_REFERENCE_DOMAINS,
  DataDomain,
  getRequiredDomainsForView,
  selectDomainsToFetch,
  mergeRealtimeAndHistoricalOrders,
  mergeRealtimeAndHistoricalComandas,
  computeNextOrderNumber,
} from '../utils/firestoreSyncPolicy';
import {
  DEFAULT_DAILY_MENU_PRODUCT,
  INITIAL_PRODUCTS,
  INITIAL_PRODUCT_CATEGORIES,
  INITIAL_MODIFIER_GROUPS,
} from '../services/catalogSeed';
import {
  buildDailyMenuAuditSummary,
} from '../utils/dataPreservationUtils';
import {
  Branch,
  UserRole,
  Table,
  TableStatus,
  RestaurantArea,
  PrepStation,
  AuditLog,
  AuditEntityType,
  AuditActionType,
  Order,
  OrderItem,
  RoundDestinationInput,
  Comanda,
  ComandaStatus,
  ComandaItemStatus,
  InventoryItem,
  InventoryMovement,
  ProductionLog,
  CashShift,
  CashMovement,
  Payment,
  MenuCategory,
  MenuItem,
  KitchenStation,
  OrderType,
  PaymentMethod,
  PaymentMethodItem,
  PaymentSplit,
  Product,
  Category,
  ModifierGroup,
  ProductStatus,
  SelectedModifierDetail,
  ProductAdjustment,
  Supplier,
  Purchase,
  SupplierAdvance,
  PurchasePayment,
  SupplierAdvanceReintegro,
  PurchaseItem,
  InventoryUnit,
  RecipeIngredient,
  Customer,
  LoyaltyTransaction,
  DocumentType,
  CustomerStatus,
  BranchReceiptSnapshot,
  DEFAULT_BRANCH_PRINT_CONFIG,
  Separado,
  SeparadoItem,
  SeparadoStatus,
  SeparadoDeliveryStatus,
  CarteraRecord,
  CarteraProductItem,
  CarteraStatus,
  Abono,
  AbonoParentType,
  AbonoStatus,
  Expense,
  OtherIncome,
  QuickSaleVisibilityConfig,
  CashClosure,
} from '../types';
import {
  calculateOrderTotals,
  calculateRecipeDeductions,
  calculateCashBalance,
  formatCOP,
  getEffectiveTaxRate,
} from '../utils/calculations';
import {
  calculateNewAverageCost,
  determinePurchasePaymentStatus,
  validatePurchaseCancellation,
} from '../utils/purchasingUtils';
import {
  calculateEarnedPoints,
  DEFAULT_LOYALTY_CONFIG,
} from '../utils/loyaltyUtils';
import {
  formatOrderDestinationLabel,
  resolveRoundDestination,
} from '../utils/orderDestinationUtils';
import {
  calculateSelectedItemsTotals,
  markItemsAsPaid,
  isOrderFullyPaid,
  getInitialSelectedItemIds,
} from '../utils/checkoutCalculations';
import {
  recalculateCarteraBalance,
  recalculateSeparadoBalance,
  voidAbonoRecord,
  validateAbonoAmount,
  isCarteraOverdue,
} from '../utils/creditAndLayawayUtils';
import {
  validateFinancialAmount,
  calculateAdvanceAvailableBalance,
  determineAdvanceStatus,
  recalculatePurchasePayableBalance,
  voidPurchasePaymentRecord,
  voidSupplierAdvanceRecord,
} from '../utils/supplierAndPayablesUtils';
import {
  parseExcelProductRows,
  normalizeTextKey,
} from '../utils/productUtils';
import {
  resolveCarteraProductItems,
  toggleCarteraItemPaidVisual,
  calculateCarteraAdditionAmounts,
} from '../utils/carteraProductsUtils';
import {
  resolveOrderOwnership,
  filterOrdersForViewer,
  canUserManageOrder,
} from '../utils/orderVisibilityUtils';
import {
  DEFAULT_QUICK_SALE_CONFIG,
  normalizeQuickSaleConfig,
} from '../utils/quickSaleConfigUtils';
import {
  resolveActivePaymentMethods,
  getLastClosureTimestamp,
  sortClosuresNewestFirst,
  buildCurrentPeriodIncomes,
  buildCurrentPeriodDisbursements,
  validateCashClosureInputs,
  buildCashClosureRecord,
  recalculateClosureWithEditedValues,
  isLastCashClosure,
} from '../utils/cashReconciliationUtils';

interface RestaurantContextType {
  // Estado base
  branches: Branch[];
  currentBranch: Branch | null;
  setCurrentBranchId: (branchId: string) => void;
  userRole: UserRole;
  setUserRole: (role: UserRole) => void;
  staffName: string;
  setStaffName: (name: string) => void;
  isLoading: boolean;
  actionLoading: boolean;

  // Datos en tiempo real
  tables: Table[];
  areas: RestaurantArea[];
  prepStations: PrepStation[];
  auditLogs: AuditLog[];
  orders: Order[];
  visibleOrders: Order[];
  activeOrders: Order[];
  payments: Payment[];
  comandas: Comanda[];
  activeComandas: Comanda[];
  inventory: InventoryItem[];
  inventoryMovements: InventoryMovement[];
  productionLogs: ProductionLog[];
  activeShift: CashShift | null;
  cashMovements: CashMovement[];
  cashClosures: CashClosure[];
  categories: MenuCategory[];
  menuItems: MenuItem[];

  // Módulo 03: Catálogo, Productos y Variantes
  products: Product[];
  catalogCategories: Category[];
  modifierGroups: ModifierGroup[];
  dailyMenuProduct: Product;
  saveDailyMenuConfig: (params: {
    name: string;
    price: number;
    isVisible: boolean;
    featureGroups: ModifierGroup[];
  }) => Promise<void>;
  quickSaleConfig: QuickSaleVisibilityConfig;
  saveQuickSaleConfig: (config: QuickSaleVisibilityConfig) => Promise<void>;

  createProduct: (data: Omit<Product, 'id' | 'createdAt' | 'updatedAt'>) => Promise<string>;
  importProductsFromExcel: (
    rawRows: Array<Record<string, unknown>>
  ) => Promise<{
    createdCount: number;
    createdCategoriesCount: number;
    skippedDuplicates: string[];
    skippedEmpty: number;
  }>;
  updateProduct: (id: string, data: Partial<Product>) => Promise<void>;
  deleteProduct: (id: string) => Promise<void>;
  toggleProductStatus: (id: string, status: ProductStatus) => Promise<void>;

  createCategory: (data: Omit<Category, 'id' | 'createdAt'>) => Promise<string>;
  updateCategory: (id: string, data: Partial<Category>) => Promise<void>;
  toggleCategoryActive: (id: string, isActive: boolean) => Promise<void>;
  toggleCategoryVisibility: (id: string, isVisible: boolean) => Promise<void>;
  reorderCategories: (orderedIds: string[]) => Promise<void>;
  reorderProducts: (updates: Array<{ id: string; displayOrder?: number; globalOrder?: number }>) => Promise<void>;
  deleteCategory: (id: string) => Promise<void>;

  createModifierGroup: (data: Omit<ModifierGroup, 'id'>) => Promise<string>;
  updateModifierGroup: (id: string, data: Partial<ModifierGroup>) => Promise<void>;
  deleteModifierGroup: (id: string) => Promise<void>;

  // Operaciones de Mesas y Configuración (Módulo 02)
  createArea: (data: Omit<RestaurantArea, 'id' | 'branchId'>) => Promise<string>;
  updateArea: (id: string, data: Partial<RestaurantArea>) => Promise<void>;
  toggleAreaActive: (id: string, isActive: boolean) => Promise<void>;
  deleteArea: (id: string) => Promise<void>;

  createTable: (data: Omit<Table, 'id' | 'branchId'>) => Promise<string>;
  updateTable: (id: string, data: Partial<Table>) => Promise<void>;
  deleteTable: (id: string) => Promise<void>;
  setTableStatus: (
    tableId: string,
    status: TableStatus,
    extra?: { waiterId?: string; waiterName?: string; partySize?: number }
  ) => Promise<void>;
  liberateTable: (tableId: string, toCleaning?: boolean) => Promise<void>;

  createPrepStation: (data: Omit<PrepStation, 'id' | 'branchId'>) => Promise<string>;
  updatePrepStation: (id: string, data: Partial<PrepStation>) => Promise<void>;
  togglePrepStationActive: (id: string, isActive: boolean) => Promise<void>;

  logAuditAction: (params: {
    entityType: AuditEntityType;
    entityId: string;
    entityName: string;
    action: AuditActionType;
    details: string;
  }) => Promise<void>;

  // Operaciones existentes
  createOrder: (params: {
    type: OrderType;
    tableId?: string;
    customerId?: string;
    customerDocument?: string;
    customerName?: string;
    customerPhone?: string;
    customerAddress?: string;
    fromSeparadoId?: string;
    fromSeparadoCode?: string;
    advanceAmount?: number;
    items: Array<{
      menuItem: MenuItem;
      quantity: number;
      notes?: string;
      selectedModifiers?: SelectedModifierDetail[];
      adjustments?: ProductAdjustment[];
      effectiveRecipe?: RecipeIngredient[];
      isTakeout?: boolean;
      packagingFee?: number;
    }>;
    notes?: string;
    includeTip?: boolean;
    onOrderCreated?: (order: Order) => void;
  }) => Promise<string>;

  addRoundToOrder: (
    orderId: string,
    newItems: Array<{
      menuItem: MenuItem;
      quantity: number;
      notes?: string;
      selectedModifiers?: SelectedModifierDetail[];
      adjustments?: ProductAdjustment[];
      effectiveRecipe?: RecipeIngredient[];
      isTakeout?: boolean;
      packagingFee?: number;
    }>,
    destinationInput?: RoundDestinationInput
  ) => Promise<void>;
  cancelOrder: (orderId: string, reason?: string) => Promise<void>;

  updateComandaStatus: (comandaId: string, status: ComandaStatus) => Promise<void>;
  updateComandaItemStatus: (comandaId: string, orderItemId: string, status: ComandaItemStatus) => Promise<void>;

  closeAndPayOrder: (params: {
    orderId: string;
    method: PaymentMethod;
    splits?: PaymentSplit[];
    amountPaid: number;
    tipAmount: number;
    customerName?: string;
    customerNitOrCedula?: string;
    selectedItemIds?: string[];
    updatedItems?: OrderItem[];
  }) => Promise<Payment>;
  updateOrderItems: (orderId: string, updatedItems: OrderItem[]) => Promise<void>;
  toggleOrderItemCancelled: (orderId: string, itemId: string, cancel?: boolean) => Promise<void>;

  openCashShift: (initialCash: number, notes?: string) => Promise<void>;
  addCashBase: (amount: number, reason: string) => Promise<void>;
  updateCashBase: (baseId: string, newAmount: number, newReason: string) => Promise<void>;
  deleteCashBase: (baseId: string) => Promise<void>;
  closeCashShift: (actualCash: number, notes?: string) => Promise<void>;
  addCashMovement: (type: 'ingreso' | 'egreso', amount: number, reason: string) => Promise<void>;
  registerCashClosure: (params: {
    rawValuesByMethodId: Record<string, string>;
    notes?: string;
  }) => Promise<CashClosure>;
  updateCashClosureValues: (
    closureId: string,
    rawValuesByMethodId: Record<string, string>,
    notes?: string
  ) => Promise<CashClosure>;
  deleteLastCashClosure: (closureId: string) => Promise<void>;
  updateInventoryStock: (
    itemId: string,
    quantity: number,
    type: 'compra_entrada' | 'ajuste_manual' | 'merma',
    reason: string
  ) => Promise<void>;
  createInventoryItem: (params: {
    name: string;
    category?: string;
    reference?: string;
    size?: string;
    color?: string;
    barcode?: string;
    controlType?: 'por_unidad' | 'por_peso' | 'por_volumen' | 'general';
    unit: InventoryUnit;
    minStock: number;
    observations?: string;
    images?: string[];
    hasInitialStock?: boolean;
    initialQuantity?: number;
    costPerUnit?: number;
    isProducible?: boolean;
    productionRecipe?: RecipeIngredient[];
    alsoCreateProduct?: boolean;
    sellingPrice?: number;
  }) => Promise<string>;
  produceInventoryItem: (itemId: string, unitsToProduce: number, notes?: string) => Promise<void>;
  cancelProductionLog: (productionId: string, reason?: string) => Promise<void>;
  deleteInventoryItem: (itemId: string, permanent?: boolean) => Promise<void>;
  restoreInventoryItem: (itemId: string) => Promise<void>;
  updateTableStatus: (tableId: string, status: TableStatus) => Promise<void>;

  // Módulo 11: Compras, Proveedores y Gastos
  suppliers: Supplier[];
  purchases: Purchase[];
  expenses: Expense[];
  supplierAdvances: SupplierAdvance[];
  purchasePayments: PurchasePayment[];
  supplierAdvanceReintegros: SupplierAdvanceReintegro[];
  createSupplier: (data: Omit<Supplier, 'id' | 'createdAt'>) => Promise<string>;
  updateSupplier: (id: string, data: Partial<Supplier>) => Promise<void>;
  toggleSupplierStatus: (id: string, status: 'activo' | 'inactivo') => Promise<void>;
  createExpense: (data: {
    category: string;
    concept: string;
    thirdParty: string;
    paymentMethod: string;
    amount: number;
    observations: string;
  }) => Promise<Expense>;
  createPurchase: (data: {
    supplierId: string;
    supplierName: string;
    date: string;
    documentNumber: string;
    items: Array<{
      ingredientId: string;
      ingredientName: string;
      quantity: number;
      unit: InventoryUnit;
      unitCost: number;
    }>;
    paymentMethod: PaymentMethod | 'credito';
    amountPaid: number;
    observations?: string;
    appliedAdvanceIds?: string[];
  }) => Promise<string>;
  createSupplierAdvance: (data: {
    supplierId: string;
    supplierName: string;
    amount: number;
    paymentMethod: PaymentMethod;
    observations?: string;
  }) => Promise<string>;
  registerSupplierAdvanceReintegro: (params: {
    advanceId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    observations?: string;
  }) => Promise<string>;
  voidSupplierAdvance: (advanceId: string, reason: string) => Promise<void>;
  addPurchasePayment: (data: {
    purchaseId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    advanceId?: string;
    notes?: string;
  }) => Promise<void>;
  editPurchasePayment: (
    paymentId: string,
    updates: { amount: number; paymentMethod: PaymentMethod; notes?: string }
  ) => Promise<void>;
  voidPurchasePayment: (paymentId: string, reason: string) => Promise<void>;
  cancelPurchase: (purchaseId: string) => Promise<void>;

  // Módulo 12: Clientes y Fidelización
  customers: Customer[];
  loyaltyTransactions: LoyaltyTransaction[];
  createCustomer: (data: Omit<Customer, 'id' | 'createdAt' | 'loyaltyPoints' | 'totalSpent' | 'visitsCount' | 'status'>) => Promise<string>;
  updateCustomer: (id: string, data: Partial<Customer>) => Promise<void>;
  toggleCustomerStatus: (id: string, status: CustomerStatus) => Promise<void>;
  adjustCustomerPoints: (customerId: string, points: number, reason: string) => Promise<void>;

  // Módulo de Separados y Cartera
  separados: Separado[];
  cartera: CarteraRecord[];
  abonos: Abono[];

  createSeparado: (data: {
    customerId: string;
    customerName: string;
    customerPhone: string;
    customerDocument: string;
    customerAddress?: string;
    items: SeparadoItem[];
    initialDeposit: number;
    deliveryDate: string;
    deliveryTime?: string;
    reserveInventory?: boolean;
    notes?: string;
    paymentMethod?: PaymentMethod;
  }) => Promise<{ separadoId: string; receiptAbono?: Abono }>;

  registerSeparadoAbono: (params: {
    separadoId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    notes?: string;
  }) => Promise<Abono>;

  sendSeparadoToKitchen: (separadoId: string) => Promise<void>;
  finalizeSeparado: (separadoId: string) => Promise<void>;
  cancelSeparado: (separadoId: string, reason: string, refundAmount?: number) => Promise<void>;

  createCarteraRecord: (data: {
    saleId: string;
    orderNumber: number;
    customerId: string;
    customerName: string;
    customerPhone: string;
    customerDocument: string;
    customerAddress?: string;
    totalAmount: number;
    initialPayment: number;
    dueDate: string;
    notes?: string;
    paymentMethod?: PaymentMethod;
  }) => Promise<{ carteraId: string; receiptAbono?: Abono }>;

  sendOrderToCartera: (params: {
    orderId: string;
    customerId?: string;
    customerName: string;
    customerPhone: string;
    customerDocument: string;
    customerAddress?: string;
    dueDate: string;
    notes?: string;
    updatedItems?: OrderItem[];
    tipAmount?: number;
  }) => Promise<CarteraRecord>;

  registerCarteraAbono: (params: {
    carteraId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    notes?: string;
  }) => Promise<Abono>;

  editAbono: (abonoId: string, updates: { notes?: string; paymentMethod?: PaymentMethod }) => Promise<void>;
  voidAbono: (abonoId: string, reason: string) => Promise<void>;
  cancelCarteraRecord: (carteraId: string, reason: string) => Promise<void>;
  deleteCarteraRecord: (carteraId: string) => Promise<void>;
  toggleCarteraItemPaidChecked: (
    carteraId: string,
    itemId: string,
    checked?: boolean
  ) => Promise<void>;
  addProductsToCarteraRecord: (params: {
    carteraId: string;
    newItems: Array<{
      menuItem: MenuItem;
      quantity: number;
      notes?: string;
      selectedModifiers?: SelectedModifierDetail[];
      adjustments?: ProductAdjustment[];
      effectiveRecipe?: RecipeIngredient[];
    }>;
    sendToKitchen: boolean;
  }) => Promise<{
    addedTotal: number;
    newTotalAmount: number;
    newBalanceDue: number;
    sentToKitchen: boolean;
  }>;

  // Medios de Pago
  paymentMethods: PaymentMethodItem[];
  createPaymentMethod: (data: Omit<PaymentMethodItem, 'id' | 'createdAt'>) => Promise<string>;
  updatePaymentMethod: (id: string, updates: Partial<PaymentMethodItem>) => Promise<void>;
  deletePaymentMethod: (id: string) => Promise<void>;
  togglePaymentMethodStatus: (id: string, status?: boolean) => Promise<void>;

  // Otros Ingresos
  otherIncomes: OtherIncome[];
  createOtherIncome: (data: {
    date?: string;
    concept: string;
    thirdParty?: string;
    paymentMethod: PaymentMethod;
    amount: number;
    observations?: string;
  }) => Promise<OtherIncome>;
  updateOtherIncome: (id: string, updates: Partial<OtherIncome>) => Promise<void>;
  voidOtherIncome: (id: string, reason: string) => Promise<void>;
  voidPayment: (paymentId: string, reason: string) => Promise<void>;

  // Carga bajo demanda por vista (solo lo operativo permanece en tiempo real)
  ensureViewDataLoaded: (view: AppView, options?: { force?: boolean }) => Promise<void>;
  refreshDataDomains: (domains: readonly DataDomain[], options?: { force?: boolean }) => Promise<void>;
  isSyncingViewData: boolean;

  clearAllTransactionalRecords: () => Promise<void>;
}

export const DEFAULT_PAYMENT_METHODS: Omit<PaymentMethodItem, 'id' | 'createdAt'>[] = [
  {
    name: 'Efectivo',
    category: 'efectivo',
    description: 'Billetes y monedas en caja física (afecta arqueo de efectivo)',
    isActive: true,
    requiresReference: false,
    isCashType: true,
  },
  {
    name: 'Transferencia Bancaria',
    category: 'transferencia',
    bankName: 'Bancolombia',
    description: 'Transferencia directa a cuenta bancaria empresarial',
    isActive: true,
    requiresReference: true,
    isCashType: false,
  },
  {
    name: 'Nequi',
    category: 'billetera_digital',
    bankName: 'Nequi',
    description: 'Transferencia o escaneo de código QR Nequi',
    isActive: true,
    requiresReference: true,
    isCashType: false,
  },
  {
    name: 'Daviplata',
    category: 'billetera_digital',
    bankName: 'Davivienda / Daviplata',
    description: 'Transferencia o escaneo de código QR Daviplata',
    isActive: true,
    requiresReference: true,
    isCashType: false,
  },
  {
    name: 'Tarjeta Débito / Crédito',
    category: 'tarjeta',
    description: 'Datáfono POS (Redeban, CredibanCo, Bold, etc.)',
    isActive: true,
    requiresReference: true,
    isCashType: false,
  },
];

const RestaurantContext = createContext<RestaurantContextType | null>(null);

export const RestaurantProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser, isAuthenticated, branches: authBranches } = useAuth();
  const branches = useMemo(
    () => (authBranches.length > 0 ? authBranches : INITIAL_BRANCHES),
    [authBranches]
  );
  const [currentBranchId, setCurrentBranchId] = useState<string>('sede-buga');
  const [userRole, setUserRole] = useState<UserRole>(() => currentUser?.role || 'administrador');
  const [staffName, setStaffName] = useState<string>(() => currentUser?.fullName?.trim() || 'Usuario');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [isSyncingViewData, setIsSyncingViewData] = useState<boolean>(false);

  // Medios de Pago
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodItem[]>([]);
  // Otros Ingresos
  const [otherIncomes, setOtherIncomes] = useState<OtherIncome[]>([]);
  // Configuración de visibilidad para Venta Rápida (Mostrador)
  const [quickSaleConfig, setQuickSaleConfig] = useState<QuickSaleVisibilityConfig>(DEFAULT_QUICK_SALE_CONFIG);

  // Colecciones operativas en tiempo real + históricos bajo demanda
  const [tables, setTables] = useState<Table[]>([]);
  const [areas, setAreas] = useState<RestaurantArea[]>([]);
  const [prepStations, setPrepStations] = useState<PrepStation[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [realtimeActiveOrders, setRealtimeActiveOrders] = useState<Order[]>([]);
  const [historicalOrders, setHistoricalOrders] = useState<Order[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [realtimeActiveComandas, setRealtimeActiveComandas] = useState<Comanda[]>([]);
  const [historicalComandas, setHistoricalComandas] = useState<Comanda[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [inventoryMovements, setInventoryMovements] = useState<InventoryMovement[]>([]);
  const [productionLogs, setProductionLogs] = useState<ProductionLog[]>([]);
  const [activeShift, setActiveShift] = useState<CashShift | null>(null);
  const [cashMovements, setCashMovements] = useState<CashMovement[]>([]);
  const [cashClosures, setCashClosures] = useState<CashClosure[]>([]);
  const [categories, setCategories] = useState<MenuCategory[]>(INITIAL_CATEGORIES);
  const [menuItems, setMenuItems] = useState<MenuItem[]>(INITIAL_MENU_ITEMS);
  const [separados, setSeparados] = useState<Separado[]>([]);
  const [cartera, setCartera] = useState<CarteraRecord[]>([]);
  const [abonos, setAbonos] = useState<Abono[]>([]);
  const [products, setProducts] = useState<Product[]>(INITIAL_PRODUCTS);
  const [catalogCategories, setCatalogCategories] = useState<Category[]>(INITIAL_PRODUCT_CATEGORIES);
  const [modifierGroups, setModifierGroups] = useState<ModifierGroup[]>(INITIAL_MODIFIER_GROUPS);

  // Módulo 11: Compras, Proveedores y Gastos
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [supplierAdvances, setSupplierAdvances] = useState<SupplierAdvance[]>([]);
  const [purchasePayments, setPurchasePayments] = useState<PurchasePayment[]>([]);
  const [supplierAdvanceReintegros, setSupplierAdvanceReintegros] = useState<SupplierAdvanceReintegro[]>([]);

  // Módulo 12: Clientes y Fidelización
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loyaltyTransactions, setLoyaltyTransactions] = useState<LoyaltyTransaction[]>([]);

  // Registro de última carga por dominio bajo demanda y consecutivo de pedidos
  const lastLoadedAtRef = useRef<Partial<Record<DataDomain, number>>>({});
  const inFlightDomainsRef = useRef<Set<DataDomain>>(new Set());
  const lastOrderNumberRef = useRef<number | null>(null);
  const startupDomainSet = useMemo(() => new Set<DataDomain>(STARTUP_REFERENCE_DOMAINS), []);

  // Fusión limpia: pedidos/comandas activos en tiempo real SIEMPRE prevalecen sobre el historial bajo demanda
  const orders = useMemo(
    () => mergeRealtimeAndHistoricalOrders(realtimeActiveOrders, historicalOrders),
    [realtimeActiveOrders, historicalOrders]
  );

  const comandas = useMemo(
    () => mergeRealtimeAndHistoricalComandas(realtimeActiveComandas, historicalComandas),
    [realtimeActiveComandas, historicalComandas]
  );

  // Sincronizar rol y nombre real del usuario autenticado (evitar usar cargos genéricos)
  useEffect(() => {
    if (currentUser) {
      if (currentUser.role) {
        setUserRole(currentUser.role);
      }
      if (currentUser.fullName?.trim()) {
        setStaffName(currentUser.fullName.trim());
      }
    }
  }, [currentUser]);

  // Inicialización y Seed (solo tras iniciar sesión, una sola vez si PostgreSQL está vacío)
  useEffect(() => {
    let isMounted = true;
    setIsLoading(false);
    if (!isAuthenticated || !currentUser) return;
    async function init() {
      try {
        await initializeAuthAndConnection();
        await checkAndSeedInitialData();
      } catch (err) {
        console.error('Initial setup error:', err);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }
    init();
    return () => {
      isMounted = false;
    };
  }, [isAuthenticated, currentUser?.id]);

  const currentBranch = branches.find((b) => b.id === currentBranchId) || branches[0] || null;

  // Cargador individual bajo demanda (getDocs) para dominios NO operativos
  const loadSingleDomain = useCallback(async (domain: DataDomain, branchId: string) => {
    switch (domain) {
      case 'catalogConfig': {
        const [menuCatSnap, menuItemsSnap, catSnap] = await Promise.all([
          getDocs(collection(db, 'menuCategories')),
          getDocs(collection(db, 'menuItems')),
          getDocs(collection(db, 'categories')),
        ]);
        const menuCatList: MenuCategory[] = [];
        menuCatSnap.forEach((d) => menuCatList.push({ ...d.data(), id: d.id } as MenuCategory));
        setCategories(menuCatList.sort((a, b) => a.order - b.order));

        const menuItemList: MenuItem[] = [];
        menuItemsSnap.forEach((d) => menuItemList.push({ ...d.data(), id: d.id } as MenuItem));
        setMenuItems(menuItemList);

        if (!(catSnap.empty && catSnap.metadata.fromCache)) {
          const catList: Category[] = [];
          catSnap.forEach((d) => {
            const item = { ...d.data(), id: d.id } as Category & { isDeleted?: boolean };
            if (!item.isDeleted) {
              catList.push(item as Category);
            }
          });
          setCatalogCategories(catList.sort((a, b) => (a.order || 0) - (b.order || 0)));
        }
        break;
      }

      case 'paymentMethods': {
        const snap = await getDocs(query(collection(db, 'payment_methods')));
        if (!(snap.empty && snap.metadata.fromCache)) {
          const rawList: PaymentMethodItem[] = [];
          snap.forEach((d) => rawList.push({ ...d.data(), id: d.id } as PaymentMethodItem));
          const dedupedMap = new Map<string, PaymentMethodItem>();
          for (const item of rawList) {
            const key = (item.name || '').trim().toLowerCase().replace(/\s+/g, '_');
            const existing = dedupedMap.get(key);
            if (!existing) {
              dedupedMap.set(key, item);
            } else if (!existing.isActive && item.isActive) {
              dedupedMap.set(key, item);
            } else if (
              existing.isActive === item.isActive &&
              (item.createdAt || '') < (existing.createdAt || '')
            ) {
              dedupedMap.set(key, item);
            }
          }
          const uniqueList = Array.from(dedupedMap.values());
          setPaymentMethods(uniqueList.sort((a, b) => a.name.localeCompare(b.name)));
        }
        break;
      }

      case 'salonConfig': {
        const [areasSnap, prepSnap] = await Promise.all([
          getDocs(query(collection(db, 'areas'), where('branchId', '==', branchId))),
          getDocs(query(collection(db, 'prepStations'), where('branchId', '==', branchId))),
        ]);
        const areasList: RestaurantArea[] = [];
        areasSnap.forEach((d) => areasList.push({ ...d.data(), id: d.id } as RestaurantArea));
        setAreas(areasList.sort((a, b) => (a.order || 0) - (b.order || 0)));

        const prepList: PrepStation[] = [];
        prepSnap.forEach((d) => prepList.push({ ...d.data(), id: d.id } as PrepStation));
        setPrepStations(prepList.sort((a, b) => (a.order || 0) - (b.order || 0)));
        break;
      }

      case 'inventoryItems': {
        const snap = await getDocs(query(collection(db, 'inventoryItems'), where('branchId', '==', branchId)));
        const list: InventoryItem[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as InventoryItem));
        setInventory(list.sort((a, b) => a.name.localeCompare(b.name)));
        break;
      }

      case 'separados': {
        const snap = await getDocs(query(collection(db, 'separados'), where('branchId', '==', branchId)));
        const list: Separado[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as Separado));
        setSeparados(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'cartera': {
        const snap = await getDocs(query(collection(db, 'cartera'), where('branchId', '==', branchId)));
        const list: CarteraRecord[] = [];
        snap.forEach((d) => {
          const data = d.data() as CarteraRecord & { isDeleted?: boolean };
          if (!data.isDeleted) {
            list.push({ ...data, id: d.id });
          }
        });
        setCartera(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'customers': {
        const snap = await getDocs(query(collection(db, 'customers')));
        const list: Customer[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as Customer));
        setCustomers(list.sort((a, b) => a.name.localeCompare(b.name)));
        break;
      }

      case 'ordersHistory': {
        const snap = await getDocs(query(collection(db, 'orders'), where('branchId', '==', branchId)));
        const list: Order[] = [];
        let maxNum = lastOrderNumberRef.current || 0;
        snap.forEach((d) => {
          const ord = { ...d.data(), id: d.id } as Order;
          list.push(ord);
          if (typeof ord.orderNumber === 'number' && ord.orderNumber > maxNum) {
            maxNum = ord.orderNumber;
          }
        });
        if (maxNum > (lastOrderNumberRef.current || 0)) {
          lastOrderNumberRef.current = maxNum;
        }
        setHistoricalOrders(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'comandasHistory': {
        const snap = await getDocs(query(collection(db, 'comandas'), where('branchId', '==', branchId)));
        const list: Comanda[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as Comanda));
        setHistoricalComandas(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'payments': {
        const snap = await getDocs(query(collection(db, 'payments'), where('branchId', '==', branchId)));
        const list: Payment[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as Payment));
        setPayments(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'cashMovements': {
        const snap = await getDocs(query(collection(db, 'cashMovements'), where('branchId', '==', branchId)));
        const list: CashMovement[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as CashMovement));
        setCashMovements(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'cashClosures': {
        const snap = await getDocs(query(collection(db, 'cashClosures'), where('branchId', '==', branchId)));
        const list: CashClosure[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as CashClosure));
        setCashClosures(sortClosuresNewestFirst(list));
        break;
      }

      case 'expenses': {
        const snap = await getDocs(query(collection(db, 'expenses'), where('branchId', '==', branchId)));
        const list: Expense[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as Expense));
        setExpenses(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'otherIncomes': {
        const snap = await getDocs(query(collection(db, 'other_incomes'), where('branchId', '==', branchId)));
        const list: OtherIncome[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as OtherIncome));
        setOtherIncomes(list.sort((a, b) => new Date(b.date || b.createdAt).getTime() - new Date(a.date || a.createdAt).getTime()));
        break;
      }

      case 'abonos': {
        const snap = await getDocs(query(collection(db, 'abonos'), where('branchId', '==', branchId)));
        const list: Abono[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as Abono));
        setAbonos(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'inventoryMovements': {
        const snap = await getDocs(query(collection(db, 'inventoryMovements'), where('branchId', '==', branchId)));
        const list: InventoryMovement[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as InventoryMovement));
        setInventoryMovements(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'productionLogs': {
        const snap = await getDocs(query(collection(db, 'productionLogs'), where('branchId', '==', branchId)));
        const list: ProductionLog[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as ProductionLog));
        setProductionLogs(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'auditLogs': {
        const snap = await getDocs(query(collection(db, 'auditLogs'), where('branchId', '==', branchId)));
        const list: AuditLog[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as AuditLog));
        setAuditLogs(list.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()));
        break;
      }

      case 'suppliers': {
        const snap = await getDocs(query(collection(db, 'suppliers')));
        const list: Supplier[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as Supplier));
        setSuppliers(list);
        break;
      }

      case 'purchases': {
        const snap = await getDocs(query(collection(db, 'purchases'), where('branchId', '==', branchId)));
        const list: Purchase[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as Purchase));
        setPurchases(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }

      case 'supplierAdvances': {
        const snap = await getDocs(query(collection(db, 'supplierAdvances'), where('branchId', '==', branchId)));
        const list: SupplierAdvance[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as SupplierAdvance));
        setSupplierAdvances(list);
        break;
      }

      case 'purchasePayments': {
        const snap = await getDocs(query(collection(db, 'purchasePayments'), where('branchId', '==', branchId)));
        const list: PurchasePayment[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as PurchasePayment));
        setPurchasePayments(list);
        break;
      }

      case 'supplierAdvanceReintegros': {
        const snap = await getDocs(query(collection(db, 'supplierAdvanceReintegros'), where('branchId', '==', branchId)));
        const list: SupplierAdvanceReintegro[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as SupplierAdvanceReintegro));
        setSupplierAdvanceReintegros(list);
        break;
      }

      case 'loyaltyTransactions': {
        const snap = await getDocs(query(collection(db, 'loyaltyTransactions'), where('branchId', '==', branchId)));
        const list: LoyaltyTransaction[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as LoyaltyTransaction));
        setLoyaltyTransactions(list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
        break;
      }
    }
  }, []);

  // Carga bajo demanda con deduplicación y TTL
  const refreshDataDomains = useCallback(
    async (domains: readonly DataDomain[], options?: { force?: boolean }) => {
      if (!isAuthenticated || !currentUser || !currentBranchId || domains.length === 0) return;

      const nowMs = Date.now();
      const targetDomains = selectDomainsToFetch(domains, lastLoadedAtRef.current, nowMs, {
        force: options?.force,
      }).filter((d) => !inFlightDomainsRef.current.has(d));

      if (targetDomains.length === 0) return;

      targetDomains.forEach((d) => inFlightDomainsRef.current.add(d));
      setIsSyncingViewData(true);

      try {
        await Promise.all(
          targetDomains.map(async (domain) => {
            try {
              await loadSingleDomain(domain, currentBranchId);
              lastLoadedAtRef.current[domain] = Date.now();
            } catch (err) {
              console.warn(`Aviso cargando dominio bajo demanda (${domain}):`, err);
            } finally {
              inFlightDomainsRef.current.delete(domain);
            }
          })
        );
      } finally {
        if (inFlightDomainsRef.current.size === 0) {
          setIsSyncingViewData(false);
        }
      }
    },
    [isAuthenticated, currentUser, currentBranchId, loadSingleDomain]
  );

  // Refrescar únicamente dominios ya cargados en sesión o de referencia inicial (0 lecturas innecesarias)
  const refreshLoadedDomains = useCallback(
    async (domains: readonly DataDomain[]) => {
      const relevant = domains.filter(
        (d) => startupDomainSet.has(d) || Boolean(lastLoadedAtRef.current[d])
      );
      if (relevant.length === 0) return;
      await refreshDataDomains(relevant, { force: true });
    },
    [refreshDataDomains, startupDomainSet]
  );

  // Cargar bajo demanda los dominios necesarios para la vista activa
  const ensureViewDataLoaded = useCallback(
    async (view: AppView, options?: { force?: boolean }) => {
      const domains = getRequiredDomainsForView(view);
      if (domains.length === 0) return;
      await refreshDataDomains(domains, options);
    },
    [refreshDataDomains]
  );

  // Consecutivo monotónico de pedidos sin depender de mantener todo el histórico de pedidos en tiempo real
  const allocateNextOrderNumber = useCallback(
    async (branchId: string): Promise<number> => {
      const counterRef = doc(db, 'system_settings', `counters_${branchId}`);
      let persistedLast: number | null = lastOrderNumberRef.current;

      try {
        const counterSnap = await getDoc(counterRef);
        if (counterSnap.exists()) {
          const data = counterSnap.data() as { lastOrderNumber?: number };
          if (typeof data?.lastOrderNumber === 'number') {
            persistedLast = Math.max(persistedLast || 0, data.lastOrderNumber);
          }
        } else {
          // Primera vez tras optimización: descubrir el consecutivo más alto real en la sucursal una sola vez
          const histSnap = await getDocs(query(collection(db, 'orders'), where('branchId', '==', branchId)));
          let maxHist = persistedLast || 0;
          histSnap.forEach((d) => {
            const num = (d.data() as { orderNumber?: number })?.orderNumber;
            if (typeof num === 'number' && num > maxHist) {
              maxHist = num;
            }
          });
          if (maxHist > 0) {
            persistedLast = maxHist;
          }
        }
      } catch (err) {
        console.warn('No se pudo leer contador persistido de pedidos; usando máximo local:', err);
      }

      const nextNumber = computeNextOrderNumber(orders, persistedLast);
      lastOrderNumberRef.current = nextNumber;

      try {
        await setDoc(
          counterRef,
          {
            branchId,
            lastOrderNumber: nextNumber,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      } catch (err) {
        console.warn('No se pudo persistir contador de pedidos:', err);
      }

      return nextNumber;
    },
    [orders]
  );

  // ============================================================================
  // TIER 1A — LISTENERS OPERATIVOS GLOBALES EN TIEMPO REAL (solo tras iniciar sesión)
  // Únicamente catálogo vivo (Productos, Modificadores/Menú del Día, Venta Rápida)
  // ============================================================================
  useEffect(() => {
    if (!isAuthenticated || !currentUser) return;

    // Módulo 03: Modificadores y Menú del Día en tiempo real
    const unsubModGroups = onSnapshot(
      collection(db, 'modifierGroups'),
      (snap) => {
        const list: ModifierGroup[] = [];
        snap.forEach((d) => {
          const item = { ...d.data(), id: d.id } as ModifierGroup;
          if (item.isActive !== false) {
            list.push(item);
          }
        });
        if (!snap.empty || snap.metadata.hasPendingWrites) {
          setModifierGroups(list);
        } else if (list.length > 0) {
          setModifierGroups(list);
        }
      },
      (error) => console.warn('Aviso listener modifierGroups:', error)
    );

    // Módulo 03: Productos y disponibilidad en vivo (solo lectura reactiva)
    const unsubProducts = onSnapshot(
      collection(db, 'products'),
      (snap) => {
        if (snap.empty && snap.metadata.fromCache) {
          return;
        }
        const list: Product[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as Product));
        const dailyIdx = list.findIndex((p) => p.id === 'prod-almuerzo-del-dia' || p.isDailyMenu);
        if (dailyIdx > 0) {
          const [daily] = list.splice(dailyIdx, 1);
          list.unshift(daily);
        }
        setProducts(list);
      },
      (error) => console.warn('Aviso listener products:', error)
    );

    // Configuración de visibilidad de Venta Rápida (1 documento)
    const unsubQuickSaleConfig = onSnapshot(
      doc(db, 'system_settings', 'quick_sale_config'),
      (snap) => {
        if (snap.exists()) {
          setQuickSaleConfig(normalizeQuickSaleConfig(snap.data() as Partial<QuickSaleVisibilityConfig>));
        } else {
          setQuickSaleConfig(DEFAULT_QUICK_SALE_CONFIG);
        }
      },
      (error) => {
        console.warn('Error leyendo configuración de Venta Rápida:', error);
      }
    );

    return () => {
      unsubModGroups();
      unsubProducts();
      unsubQuickSaleConfig();
    };
  }, [isAuthenticated, currentUser]);

  // ============================================================================
  // TIER 1B — LISTENERS OPERATIVOS POR SUCURSAL EN TIEMPO REAL (solo operación viva)
  // Mesas + Pedidos ABIERTOS + Comandas ACTIVAS + Turno de Caja ABIERTO
  // ============================================================================
  useEffect(() => {
    // Reiniciar caché por sucursal / cierre de sesión
    lastLoadedAtRef.current = {};
    inFlightDomainsRef.current.clear();
    lastOrderNumberRef.current = null;
    setHistoricalOrders([]);
    setHistoricalComandas([]);

    if (!isAuthenticated || !currentUser || !currentBranchId) {
      setRealtimeActiveOrders([]);
      setRealtimeActiveComandas([]);
      setTables([]);
      setActiveShift(null);
      return;
    }

    // 1. Mesas de la sucursal (estado operativo en vivo)
    const tablesQ = query(collection(db, 'tables'), where('branchId', '==', currentBranchId));
    const unsubTables = onSnapshot(
      tablesQ,
      (snap) => {
        const list: Table[] = [];
        snap.forEach((d) => {
          const item = { ...d.data(), id: d.id } as Table & { isDeleted?: boolean };
          if (!item.isDeleted) {
            list.push(item as Table);
          }
        });
        setTables(list.sort((a, b) => a.number - b.number));
      },
      (error) => console.warn('Aviso listener tables:', error)
    );

    // 2. Pedidos ÚNICAMENTE ABIERTOS (el historial cerrado/anulado carga bajo demanda)
    const activeOrdersQ = query(
      collection(db, 'orders'),
      where('branchId', '==', currentBranchId),
      where('status', '==', 'abierto')
    );
    const unsubActiveOrders = onSnapshot(
      activeOrdersQ,
      (snap) => {
        const list: Order[] = [];
        let maxNum = lastOrderNumberRef.current || 0;
        snap.forEach((d) => {
          const ord = { ...d.data(), id: d.id } as Order;
          list.push(ord);
          if (typeof ord.orderNumber === 'number' && ord.orderNumber > maxNum) {
            maxNum = ord.orderNumber;
          }
        });
        if (maxNum > (lastOrderNumberRef.current || 0)) {
          lastOrderNumberRef.current = maxNum;
        }
        setRealtimeActiveOrders(
          list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        );
      },
      (error) => console.warn('Aviso listener orders activos:', error)
    );

    // 3. Comandas ÚNICAMENTE ACTIVAS para Cocina KDS (nueva, en_preparacion, lista)
    let fallbackComandasUnsub: (() => void) | null = null;
    const activeComandasQ = query(
      collection(db, 'comandas'),
      where('branchId', '==', currentBranchId),
      where('status', 'in', [...ACTIVE_COMANDA_STATUSES])
    );
    const unsubActiveComandas = onSnapshot(
      activeComandasQ,
      (snap) => {
        const list: Comanda[] = [];
        snap.forEach((d) => list.push({ ...d.data(), id: d.id } as Comanda));
        setRealtimeActiveComandas(
          list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        );
      },
      (error: any) => {
        if (error?.code === 'failed-precondition') {
          console.warn('Filtro compuesto de comandas requiere índice; usando suscripción filtrada en memoria.');
          const simpleQ = query(collection(db, 'comandas'), where('branchId', '==', currentBranchId));
          fallbackComandasUnsub = onSnapshot(
            simpleQ,
            (snap) => {
              const list: Comanda[] = [];
              snap.forEach((d) => {
                const c = { ...d.data(), id: d.id } as Comanda;
                if (c.status !== 'servida' && c.status !== 'cancelada') {
                  list.push(c);
                }
              });
              setRealtimeActiveComandas(
                list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
              );
            },
            (fallbackErr) => console.warn('Aviso listener comandas fallback:', fallbackErr)
          );
          return;
        }
        console.warn('Aviso listener comandas activas:', error);
      }
    );

    // 4. Turno de caja abierto (0 o 1 documento)
    const shiftQ = query(
      collection(db, 'cashShifts'),
      where('branchId', '==', currentBranchId),
      where('status', '==', 'abierto')
    );
    const unsubShift = onSnapshot(
      shiftQ,
      (snap) => {
        if (!snap.empty) {
          const doc0 = snap.docs[0];
          setActiveShift({ ...doc0.data(), id: doc0.id } as CashShift);
        } else {
          setActiveShift(null);
        }
      },
      (error) => console.warn('Aviso listener cashShifts:', error)
    );

    // Carga inicial de dominios de referencia en Cloud SQL
    void refreshDataDomains(STARTUP_REFERENCE_DOMAINS, { force: true });

    // Sincronización en tiempo real vía WebSocket para TODOS los dominios cargados (sin límites diarios)
    const COLLECTION_TO_DOMAIN: Record<string, DataDomain> = {
      menuCategories: 'catalogConfig',
      menuItems: 'catalogConfig',
      categories: 'catalogConfig',
      payment_methods: 'paymentMethods',
      areas: 'salonConfig',
      prepStations: 'salonConfig',
      inventoryItems: 'inventoryItems',
      separados: 'separados',
      cartera: 'cartera',
      customers: 'customers',
      orders: 'ordersHistory',
      comandas: 'comandasHistory',
      payments: 'payments',
      cashMovements: 'cashMovements',
      cashClosures: 'cashClosures',
      expenses: 'expenses',
      other_incomes: 'otherIncomes',
      abonos: 'abonos',
      inventoryMovements: 'inventoryMovements',
      productionLogs: 'productionLogs',
      auditLogs: 'auditLogs',
      suppliers: 'suppliers',
      purchases: 'purchases',
      supplierAdvances: 'supplierAdvances',
      purchasePayments: 'purchasePayments',
      supplierAdvanceReintegros: 'supplierAdvanceReintegros',
      loyaltyTransactions: 'loyaltyTransactions',
    };

    const unsubBroadcasts = subscribeToCollectionBroadcast(
      Object.keys(COLLECTION_TO_DOMAIN),
      (colName) => {
        const domain = COLLECTION_TO_DOMAIN[colName];
        if (domain) {
          void refreshLoadedDomains([domain]);
        }
      }
    );

    return () => {
      unsubTables();
      unsubActiveOrders();
      unsubActiveComandas();
      if (fallbackComandasUnsub) {
        fallbackComandasUnsub();
      }
      unsubShift();
      unsubBroadcasts();
    };
  }, [isAuthenticated, currentUser, currentBranchId, refreshDataDomains, refreshLoadedDomains]);

  // Contexto de visibilidad de pedidos por rol:
  // - Administrador: ve todos los pedidos activos e históricos
  // - Asesor: solo ve y gestiona sus propios pedidos
  const orderViewer = useMemo(
    () => ({
      id: currentUser?.id,
      email: currentUser?.email,
      fullName: currentUser?.fullName || staffName,
      role: userRole || currentUser?.role,
    }),
    [currentUser?.id, currentUser?.email, currentUser?.fullName, currentUser?.role, staffName, userRole]
  );

  // Listas derivadas
  const visibleOrders = useMemo(
    () => filterOrdersForViewer(orders, orderViewer),
    [orders, orderViewer]
  );
  const activeOrders = useMemo(
    () => visibleOrders.filter((o) => o.status === 'abierto'),
    [visibleOrders]
  );
  const activeComandas = comandas.filter((c) => {
    if (c.status === 'servida' || c.status === 'cancelada') return false;
    const linkedOrder = orders.find((o) => o.id === c.orderId);
    if (linkedOrder) {
      if (linkedOrder.status === 'cancelado') return false;
      if (linkedOrder.status === 'facturado') {
        const hasPendingCartera = cartera.some(
          (cr) =>
            cr.saleId === linkedOrder.id &&
            cr.status !== 'pagada' &&
            cr.status !== 'anulada' &&
            cr.balanceDue > 0
        );
        if (!hasPendingCartera) return false;
      }
    }
    return true;
  });

  // OPERACIÓN 1: Crear nuevo pedido comercial + generar 1era Comanda a Cocina + actualizar Mesa
  const createOrder = async ({
    type,
    tableId,
    customerId,
    customerDocument,
    customerName,
    customerPhone,
    customerAddress,
    fromSeparadoId,
    fromSeparadoCode,
    advanceAmount,
    items,
    notes,
    includeTip = true,
    onOrderCreated,
  }: {
    type: OrderType;
    tableId?: string;
    customerId?: string;
    customerDocument?: string;
    customerName?: string;
    customerPhone?: string;
    customerAddress?: string;
    fromSeparadoId?: string;
    fromSeparadoCode?: string;
    advanceAmount?: number;
    items: Array<{
      menuItem: MenuItem;
      quantity: number;
      notes?: string;
      selectedModifiers?: SelectedModifierDetail[];
      adjustments?: ProductAdjustment[];
      effectiveRecipe?: RecipeIngredient[];
      isTakeout?: boolean;
      packagingFee?: number;
    }>;
    notes?: string;
    includeTip?: boolean;
    onOrderCreated?: (order: Order) => void;
  }): Promise<string> => {
    if (actionLoading) throw new Error('Operación en proceso');
    setActionLoading(true);

    try {
      const orderId = `ord-${Date.now()}`;
      const orderNumber = await allocateNextOrderNumber(currentBranchId);

      let tableName = '';
      if (type === 'mesa' && tableId) {
        const targetTable = tables.find((t) => t.id === tableId);
        tableName = targetTable ? `Mesa ${targetTable.number} (${targetTable.zone})` : 'Mesa';
      } else {
        tableName = type === 'mostrador' ? 'Mostrador' : type === 'para_llevar' ? 'Para Llevar' : 'Domicilio';
      }

      // Estructurar items de la orden
      const orderItems: OrderItem[] = items.map((it, idx) => ({
        id: `oi-${orderId}-${idx + 1}`,
        menuItemId: it.menuItem.id,
        name: it.menuItem.name,
        price: it.menuItem.price,
        quantity: it.quantity,
        station: it.menuItem.station,
        notes: it.notes || '',
        roundNumber: 1,
        sentToKitchen: true, // Ya se envía en la primera comanda
        selectedModifiers: it.selectedModifiers || [],
        adjustments: it.adjustments || [],
        effectiveRecipe: it.effectiveRecipe || it.menuItem.recipe || [],
        isTakeout: Boolean(it.isTakeout),
        packagingFee: it.isTakeout ? Math.max(0, Math.round(it.packagingFee || 0)) : 0,
      }));

      // Totales
      const taxRate = getEffectiveTaxRate(currentBranch);
      const { subtotal, tax, tip, total } = calculateOrderTotals(orderItems, taxRate, includeTip, 0.10);

      const now = new Date().toISOString();
      const ownership = resolveOrderOwnership(currentUser, staffName, userRole);

      const newOrder: Order = {
        id: orderId,
        branchId: currentBranchId,
        orderNumber,
        type,
        tableId: tableId || null,
        tableName,
        customerId: customerId || undefined,
        customerDocument: customerDocument || undefined,
        customerName: customerName || (type === 'mesa' ? tableName : 'Cliente General'),
        customerPhone: customerPhone || '',
        customerAddress: customerAddress || '',
        fromSeparadoId: fromSeparadoId || undefined,
        fromSeparadoCode: fromSeparadoCode || undefined,
        advanceAmount: advanceAmount && advanceAmount > 0 ? advanceAmount : undefined,
        deliveryStatus: type === 'domicilio' ? 'recibido' : undefined,
        paymentStatus: type === 'domicilio' ? 'contraentrega' : undefined,
        status: 'abierto',
        items: orderItems,
        subtotal,
        tax,
        tip,
        total,
        waiterId: ownership.waiterId,
        waiterName: ownership.waiterName,
        createdByUserId: ownership.createdByUserId,
        createdByEmail: ownership.createdByEmail,
        notes: notes || '',
        currentRound: 1,
        createdAt: now,
        updatedAt: now,
      };

      // 1. Guardar orden y actualizar estado operativo local de inmediato para habilitar cobro instantáneo
      await setDoc(doc(db, 'orders', orderId), sanitizeFirestoreData(newOrder));
      setRealtimeActiveOrders((prev) => (prev.some((o) => o.id === orderId) ? prev : [newOrder, ...prev]));

      // 2. Si es mesa, marcarla ocupada
      if (type === 'mesa' && tableId) {
        await updateDoc(
          doc(db, 'tables', tableId),
          sanitizeFirestoreData({
            status: 'ocupada',
            currentOrderId: orderId,
            assignedWaiterId: ownership.createdByUserId || undefined,
            assignedWaiterName: ownership.waiterName,
            openedAt: now,
            updatedAt: now,
          })
        );
      }

      // 3. Generar comanda de cocina para Ronda 1
      const comandaId = `com-${Date.now()}`;
      const comanda: Comanda = {
        id: comandaId,
        branchId: currentBranchId,
        orderId,
        orderNumber,
        tableName,
        orderType: type,
        roundNumber: 1,
        status: 'nueva',
        items: orderItems.map((oi) => ({
          orderItemId: oi.id,
          menuItemId: oi.menuItemId,
          name: oi.name,
          quantity: oi.quantity,
          station: oi.station,
          notes: oi.notes,
          selectedModifiers: oi.selectedModifiers || [],
          isTakeout: Boolean(oi.isTakeout),
          packagingFee: oi.isTakeout ? oi.packagingFee || 0 : 0,
          status: 'pendiente',
        })),
        waiterName: staffName,
        createdAt: now,
        updatedAt: now,
      };
      await setDoc(doc(db, 'comandas', comandaId), sanitizeFirestoreData(comanda));

      // 3.1 Si el pedido proviene de un Separado, marcar el separado como completado / convertido en pedido activo
      if (fromSeparadoId) {
        await updateDoc(doc(db, 'separados', fromSeparadoId), {
          status: 'completado',
          sentToKitchen: true,
          deliveryStatus: 'en_cocina',
          kitchenComandaId: comandaId,
          finalSaleId: orderId,
          updatedAt: now,
        }).catch((err) => console.warn('Error actualizando estado del separado:', err));

        setSeparados((prev) =>
          prev.map((s) =>
            s.id === fromSeparadoId
              ? {
                  ...s,
                  sentToKitchen: true,
                  deliveryStatus: 'en_cocina',
                  kitchenComandaId: comandaId,
                  finalSaleId: orderId,
                  updatedAt: now,
                }
              : s
          )
        );

        await logAuditAction({
          entityType: 'pedidos',
          entityId: orderId,
          entityName: `Separado #${fromSeparadoCode || fromSeparadoId} → Pedido #${orderNumber}`,
          action: 'create',
          details: `Separado #${fromSeparadoCode || fromSeparadoId} enviado a cocina y convertido en Pedido Activo #${orderNumber} (${tableName}) con abono anticipado de ${formatCOP(advanceAmount || 0)}`,
        });
      }

      // 4. Descontar inventario según recetas (Trazabilidad Kardex)
      const recipeDeductions = calculateRecipeDeductions(
        items.map((i) => ({ recipe: i.effectiveRecipe || i.menuItem.recipe, quantity: i.quantity }))
      );
      const stockUpdates = new Map<string, number>();
      const newMovs: InventoryMovement[] = [];
      for (const [invId, deduction] of Object.entries(recipeDeductions)) {
        const invItem = inventory.find((it) => it.id === invId);
        if (invItem) {
          const previousStock = invItem.currentStock;
          const newStock = Math.max(0, previousStock - deduction.quantity);
          await updateDoc(doc(db, 'inventoryItems', invId), {
            currentStock: newStock,
            updatedAt: now,
          });
          stockUpdates.set(invId, newStock);

          // Registrar movimiento en Kardex
          const movId = `mov-${Date.now()}-${invId}`;
          const mov: InventoryMovement = {
            id: movId,
            branchId: currentBranchId,
            itemId: invId,
            itemName: invItem.name,
            type: 'consumo_comanda',
            quantity: deduction.quantity,
            previousStock,
            newStock,
            reason: `Consumo comanda #${orderNumber} Ronda 1`,
            userId: userRole,
            userName: staffName,
            createdAt: now,
          };
          await setDoc(doc(db, 'inventoryMovements', movId), mov);
          newMovs.push(mov);
        }
      }
      if (stockUpdates.size > 0) {
        setInventory((prev) =>
          prev.map((it) =>
            stockUpdates.has(it.id)
              ? { ...it, currentStock: stockUpdates.get(it.id)!, updatedAt: now }
              : it
          )
        );
      }
      if (newMovs.length > 0 && lastLoadedAtRef.current.inventoryMovements) {
        setInventoryMovements((prev) => [...newMovs, ...prev]);
      }

      onOrderCreated?.(newOrder);
      return orderId;
    } catch (error) {
      console.error('Error in createOrder:', error);
      handleFirestoreError(error, OperationType.CREATE, 'orders');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // Configuración de visibilidad de categorías y productos en Venta Rápida
  const saveQuickSaleConfig = async (config: QuickSaleVisibilityConfig): Promise<void> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const normalized = normalizeQuickSaleConfig({
        ...config,
        updatedAt: now,
        updatedBy: currentUser?.fullName || staffName || 'Usuario',
      });

      await setDoc(
        doc(db, 'system_settings', 'quick_sale_config'),
        sanitizeFirestoreData(normalized),
        { merge: true }
      );
      setQuickSaleConfig(normalized);

      await logAuditAction({
        entityType: 'product',
        entityId: 'quick_sale_config',
        entityName: 'Configuración de Venta Rápida',
        action: 'update',
        details: `Visibilidad actualizada: ${normalized.hiddenCategoryIds.length} categoría(s) y ${normalized.hiddenProductIds.length} producto(s) ocultos en Venta Rápida`,
      });
    } catch (error) {
      console.error('Error saving quickSaleConfig:', error);
      handleFirestoreError(error, OperationType.WRITE, 'system_settings/quick_sale_config');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN 2: Agregar Ronda de productos a un pedido existente
  // REGLA COLMENA: La cocina recibe ÚNICAMENTE los productos nuevos de esta ronda, evitando duplicar comandas.
  // Permite mantener el mismo destino o despachar la adición / trasladar el pedido a domicilio, mostrador, para llevar u otra mesa.
  const addRoundToOrder = async (
    orderId: string,
    newItems: Array<{
      menuItem: MenuItem;
      quantity: number;
      notes?: string;
      selectedModifiers?: SelectedModifierDetail[];
      adjustments?: ProductAdjustment[];
      effectiveRecipe?: RecipeIngredient[];
      isTakeout?: boolean;
      packagingFee?: number;
    }>,
    destinationInput?: RoundDestinationInput
  ) => {
    if (actionLoading) throw new Error('Operación en proceso');
    setActionLoading(true);

    try {
      const targetOrder = orders.find((o) => o.id === orderId);
      if (!targetOrder) throw new Error('Orden no encontrada');
      if (!canUserManageOrder(targetOrder, orderViewer)) {
        throw new Error('Solo puedes gestionar tus propios pedidos.');
      }

      const resolvedDest = resolveRoundDestination({
        order: targetOrder,
        input: destinationInput,
        tables,
      });

      if (!resolvedDest.valid) {
        throw new Error(resolvedDest.error || 'Destino de entrega inválido');
      }

      const nextRound = (targetOrder.currentRound || 1) + 1;
      const now = new Date().toISOString();
      const previousOrderLabel = formatOrderDestinationLabel(targetOrder);
      const attachItemDestination =
        resolvedDest.scope === 'solo_ronda' && resolvedDest.isDifferentFromOrder;

      // Convertir nuevos items
      const roundOrderItems: OrderItem[] = newItems.map((it, idx) => ({
        id: `oi-${orderId}-r${nextRound}-${idx + 1}`,
        menuItemId: it.menuItem.id,
        name: it.menuItem.name,
        price: it.menuItem.price,
        quantity: it.quantity,
        station: it.menuItem.station,
        notes: it.notes || '',
        roundNumber: nextRound,
        sentToKitchen: true,
        selectedModifiers: it.selectedModifiers || [],
        adjustments: it.adjustments || [],
        effectiveRecipe: it.effectiveRecipe || it.menuItem.recipe || [],
        isTakeout: Boolean(it.isTakeout),
        packagingFee: it.isTakeout ? Math.max(0, Math.round(it.packagingFee || 0)) : 0,
        ...(attachItemDestination ? { deliveryDestination: resolvedDest.destination } : {}),
      }));

      // Combinar con items existentes
      const allItems = [...targetOrder.items, ...roundOrderItems];

      // Recalcular totales
      const taxRate = getEffectiveTaxRate(currentBranch);
      const hasTip = targetOrder.tip > 0;
      const { subtotal, tax, tip, total } = calculateOrderTotals(allItems, taxRate, hasTip, 0.10);

      // Construir actualización de la orden (incluyendo cambio de destino completo si se eligió 'cambiar_pedido')
      const orderUpdatePayload: Record<string, any> = {
        items: allItems,
        subtotal,
        tax,
        tip,
        total,
        currentRound: nextRound,
        updatedAt: now,
      };

      if (resolvedDest.scope === 'cambiar_pedido') {
        const nextType = resolvedDest.destination.type;
        const nextTableId =
          nextType === 'mesa' ? resolvedDest.destination.tableId || null : null;
        const nextTableName =
          nextType === 'mesa'
            ? resolvedDest.destination.tableName || resolvedDest.destination.label
            : nextType === 'mostrador'
            ? 'Mostrador'
            : nextType === 'para_llevar'
            ? 'Para Llevar'
            : 'Domicilio';

        orderUpdatePayload.type = nextType;
        orderUpdatePayload.tableId = nextTableId;
        orderUpdatePayload.tableName = nextTableName;

        if (resolvedDest.destination.customerName) {
          orderUpdatePayload.customerName = resolvedDest.destination.customerName;
        } else if (nextType === 'mesa') {
          orderUpdatePayload.customerName = nextTableName;
        }

        if (resolvedDest.destination.customerPhone !== undefined) {
          orderUpdatePayload.customerPhone = resolvedDest.destination.customerPhone;
        }

        if (nextType === 'domicilio') {
          orderUpdatePayload.customerAddress = resolvedDest.destination.customerAddress || '';
          orderUpdatePayload.deliveryStatus = targetOrder.deliveryStatus || 'recibido';
          orderUpdatePayload.paymentStatus = targetOrder.paymentStatus || 'contraentrega';
        }
      }

      // Actualizar Orden
      await updateDoc(doc(db, 'orders', orderId), sanitizeFirestoreData(orderUpdatePayload));

      // Actualizar ocupación de mesas si cambió el destino completo del pedido
      if (resolvedDest.scope === 'cambiar_pedido') {
        const oldTableId = targetOrder.tableId || null;
        const newTableId =
          resolvedDest.destination.type === 'mesa'
            ? resolvedDest.destination.tableId || null
            : null;

        if (oldTableId && oldTableId !== newTableId) {
          const oldTable = tables.find((t) => t.id === oldTableId);
          if (!oldTable || oldTable.currentOrderId === orderId) {
            await updateDoc(doc(db, 'tables', oldTableId), {
              status: 'libre',
              currentOrderId: null,
              assignedWaiterName: null,
              openedAt: null,
              updatedAt: now,
            });
          }
        }

        if (newTableId && newTableId !== oldTableId) {
          await updateDoc(doc(db, 'tables', newTableId), {
            status: 'ocupada',
            currentOrderId: orderId,
            assignedWaiterName: staffName,
            openedAt: now,
            updatedAt: now,
          });
        }

        if (resolvedDest.isDifferentFromOrder) {
          await logAuditAction({
            entityType: 'pedidos',
            entityId: orderId,
            entityName: `Pedido #${targetOrder.orderNumber}`,
            action: 'update',
            details: `Destino del pedido cambiado de "${previousOrderLabel}" a "${resolvedDest.destination.label}" al agregar Ronda #${nextRound}.`,
          });
        }
      }

      // Crear Comanda para Cocina (SOLO CON LOS PRODUCTOS NUEVOS DE ESTA RONDA)
      const comandaId = `com-${Date.now()}`;
      const comandaTableName =
        resolvedDest.scope === 'mismo_lugar'
          ? targetOrder.tableName || previousOrderLabel
          : resolvedDest.destination.label;
      const comandaOrderType =
        resolvedDest.scope === 'mismo_lugar'
          ? targetOrder.type
          : resolvedDest.destination.type;

      const comanda: Comanda = {
        id: comandaId,
        branchId: currentBranchId,
        orderId,
        orderNumber: targetOrder.orderNumber,
        tableName: comandaTableName,
        orderType: comandaOrderType,
        ...(attachItemDestination ? { originTableName: previousOrderLabel } : {}),
        ...(resolvedDest.destination.customerName
          ? { customerName: resolvedDest.destination.customerName }
          : {}),
        ...(resolvedDest.destination.customerPhone
          ? { customerPhone: resolvedDest.destination.customerPhone }
          : {}),
        ...(resolvedDest.destination.customerAddress
          ? { customerAddress: resolvedDest.destination.customerAddress }
          : {}),
        roundNumber: nextRound,
        status: 'nueva',
        items: roundOrderItems.map((oi) => ({
          orderItemId: oi.id,
          menuItemId: oi.menuItemId,
          name: oi.name,
          quantity: oi.quantity,
          station: oi.station,
          notes: oi.notes,
          selectedModifiers: oi.selectedModifiers || [],
          isTakeout: Boolean(oi.isTakeout),
          packagingFee: oi.isTakeout ? oi.packagingFee || 0 : 0,
          status: 'pendiente',
        })),
        waiterName: staffName,
        createdAt: now,
        updatedAt: now,
      };
      await setDoc(doc(db, 'comandas', comandaId), sanitizeFirestoreData(comanda));

      // Descontar inventario de la nueva ronda
      const recipeDeductions = calculateRecipeDeductions(
        newItems.map((i) => ({ recipe: i.menuItem.recipe, quantity: i.quantity }))
      );
      const stockUpdates = new Map<string, number>();
      const newMovs: InventoryMovement[] = [];
      for (const [invId, deduction] of Object.entries(recipeDeductions)) {
        const invItem = inventory.find((it) => it.id === invId);
        if (invItem) {
          const previousStock = invItem.currentStock;
          const newStock = Math.max(0, previousStock - deduction.quantity);
          await updateDoc(doc(db, 'inventoryItems', invId), {
            currentStock: newStock,
            updatedAt: now,
          });
          stockUpdates.set(invId, newStock);

          const movId = `mov-${Date.now()}-${invId}`;
          const mov: InventoryMovement = {
            id: movId,
            branchId: currentBranchId,
            itemId: invId,
            itemName: invItem.name,
            type: 'consumo_comanda',
            quantity: deduction.quantity,
            previousStock,
            newStock,
            reason: `Consumo comanda #${targetOrder.orderNumber} Ronda ${nextRound}`,
            userId: userRole,
            userName: staffName,
            createdAt: now,
          };
          await setDoc(doc(db, 'inventoryMovements', movId), mov);
          newMovs.push(mov);
        }
      }
      if (stockUpdates.size > 0) {
        setInventory((prev) =>
          prev.map((it) =>
            stockUpdates.has(it.id)
              ? { ...it, currentStock: stockUpdates.get(it.id)!, updatedAt: now }
              : it
          )
        );
      }
      if (newMovs.length > 0 && lastLoadedAtRef.current.inventoryMovements) {
        setInventoryMovements((prev) => [...newMovs, ...prev]);
      }
    } catch (error) {
      console.error('Error in addRoundToOrder:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'orders');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN: Anular Pedido
  const cancelOrder = async (orderId: string, reason?: string) => {
    if (actionLoading) throw new Error('Operación en proceso');
    setActionLoading(true);

    try {
      const targetOrder = orders.find((o) => o.id === orderId);
      if (!targetOrder) throw new Error('Pedido no encontrado');
      if (!canUserManageOrder(targetOrder, orderViewer)) {
        throw new Error('Solo puedes anular tus propios pedidos.');
      }
      if (targetOrder.status === 'facturado') {
        throw new Error('No se puede anular un pedido que ya ha sido facturado y cobrado.');
      }

      const now = new Date().toISOString();
      const cancelReason = reason?.trim() || 'Anulación manual solicitada';

      // 1. Actualizar estado de la orden a 'cancelado'
      await updateDoc(doc(db, 'orders', orderId), {
        status: 'cancelado',
        deliveryStatus: 'cancelado',
        cancellationReason: cancelReason,
        cancelledAt: now,
        cancelledBy: staffName,
        updatedAt: now,
      });

      // Actualizar estado local inmediatamente (0 lecturas extra)
      setRealtimeActiveOrders((prev) => prev.filter((o) => o.id !== orderId));
      if (lastLoadedAtRef.current.ordersHistory) {
        setHistoricalOrders((prev) => {
          const updated: Order = {
            ...targetOrder,
            status: 'cancelado',
            deliveryStatus: 'cancelado',
            cancellationReason: cancelReason,
            cancelledAt: now,
            cancelledBy: staffName,
            updatedAt: now,
          };
          return prev.some((o) => o.id === orderId)
            ? prev.map((o) => (o.id === orderId ? updated : o))
            : [updated, ...prev];
        });
      }

      // 2. Si tenía mesa asignada, liberarla automáticamente
      if (targetOrder.tableId) {
        await updateDoc(doc(db, 'tables', targetOrder.tableId), {
          status: 'libre',
          currentOrderId: null,
          hasOpenTab: false,
          currentBillAmount: 0,
          occupiedSince: null,
          assignedWaiterName: null,
          openedAt: null,
          updatedAt: now,
        });
      }

      // 3. Cancelar las comandas de cocina asociadas que no estén servidas
      const relatedComandas = comandas.filter(
        (c) => c.orderId === orderId && c.status !== 'servida' && c.status !== 'cancelada'
      );
      for (const com of relatedComandas) {
        await updateDoc(doc(db, 'comandas', com.id), {
          status: 'cancelada',
          updatedAt: now,
        });
      }

      // 4. Registro en Auditoría
      await logAuditAction({
        entityType: 'pedidos',
        entityId: orderId,
        entityName: `Pedido #${targetOrder.orderNumber}`,
        action: 'status_change',
        details: `Pedido #${targetOrder.orderNumber} anulado por ${staffName} (${userRole}). Motivo: ${cancelReason}`,
      });
    } catch (error) {
      console.error('Error in cancelOrder:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'orders');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN 3: Actualizar Estado de Comanda en Cocina (KDS) - Soporta avanzar y devolver
  const updateComandaStatus = async (comandaId: string, status: ComandaStatus) => {
    try {
      const now = new Date().toISOString();
      const targetComanda = comandas.find((c) => c.id === comandaId);
      if (targetComanda) {
        const mappedItemStatus: ComandaItemStatus | null =
          status === 'nueva'
            ? 'pendiente'
            : status === 'en_preparacion'
            ? 'en_preparacion'
            : status === 'lista'
            ? 'listo'
            : status === 'servida'
            ? 'servido'
            : null;

        const updatedItems = mappedItemStatus
          ? targetComanda.items.map((it) => ({ ...it, status: mappedItemStatus }))
          : targetComanda.items;

        await updateDoc(doc(db, 'comandas', comandaId), {
          status,
          items: updatedItems,
          updatedAt: now,
        });
      } else {
        await updateDoc(doc(db, 'comandas', comandaId), {
          status,
          updatedAt: now,
        });
      }
    } catch (error) {
      console.error('Error in updateComandaStatus:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'comandas');
    }
  };

  const updateComandaItemStatus = async (comandaId: string, orderItemId: string, status: ComandaItemStatus) => {
    try {
      const targetComanda = comandas.find((c) => c.id === comandaId);
      if (!targetComanda) return;

      const updatedItems = targetComanda.items.map((it) =>
        it.orderItemId === orderItemId ? { ...it, status } : it
      );

      // Calcular el estado de la comanda según el estado de todos sus ítems (avanzar o devolver)
      const allServed = updatedItems.every((it) => it.status === 'servido');
      const allReady = updatedItems.every((it) => it.status === 'listo' || it.status === 'servido');
      const allPending = updatedItems.every((it) => it.status === 'pendiente');

      let comandaStatus: ComandaStatus = 'en_preparacion';
      if (allServed) comandaStatus = 'servida';
      else if (allReady) comandaStatus = 'lista';
      else if (allPending) comandaStatus = 'nueva';
      else comandaStatus = 'en_preparacion';

      await updateDoc(doc(db, 'comandas', comandaId), {
        items: updatedItems,
        status: comandaStatus,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error('Error in updateComandaItemStatus:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'comandas');
    }
  };

  const updateOrderItems = async (orderId: string, updatedItems: OrderItem[]) => {
    if (actionLoading) throw new Error('Operación en proceso');
    setActionLoading(true);
    try {
      const order = orders.find((o) => o.id === orderId);
      if (!order) throw new Error('Orden no encontrada');
      if (!canUserManageOrder(order, orderViewer)) {
        throw new Error('Solo puedes modificar tus propios pedidos.');
      }

      const now = new Date().toISOString();
      const taxRate = getEffectiveTaxRate(currentBranch);
      const subtotal = updatedItems
        .filter((it) => !it.cancelled)
        .reduce((acc, it) => acc + it.price * it.quantity, 0);
      const tax = Math.round(subtotal * taxRate);
      const tip = order.tip > 0 ? Math.round(subtotal * 0.10) : 0;
      const total = subtotal + tax + tip;

      await updateDoc(doc(db, 'orders', orderId), sanitizeFirestoreData({
        items: updatedItems,
        subtotal,
        tax,
        tip,
        total,
        updatedAt: now,
      }));

      if (order.tableId) {
        await updateDoc(doc(db, 'tables', order.tableId), {
          currentBillAmount: total,
          updatedAt: now,
        });
      }
    } catch (error) {
      console.error('Error updating order items:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'orders');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN: Anular (tachar) o Restaurar un producto individual dentro de un pedido sin borrarlo
  const toggleOrderItemCancelled = async (orderId: string, itemId: string, cancel?: boolean) => {
    if (actionLoading) throw new Error('Operación en proceso');
    setActionLoading(true);
    try {
      const order = orders.find((o) => o.id === orderId);
      if (!order) throw new Error('Pedido no encontrado');
      if (!canUserManageOrder(order, orderViewer)) {
        throw new Error('Solo puedes modificar tus propios pedidos.');
      }

      const now = new Date().toISOString();
      let toggledItemName = '';
      let finalCancelState = false;

      const updatedItems: OrderItem[] = (order.items || []).map((it) => {
        if (it.id === itemId) {
          if (it.paid) return it; // No anular ítems ya pagados
          const nextCancelled = cancel !== undefined ? cancel : !it.cancelled;
          toggledItemName = it.name;
          finalCancelState = nextCancelled;
          return {
            ...it,
            cancelled: nextCancelled,
            cancelledAt: nextCancelled ? now : undefined,
            cancelledBy: nextCancelled ? staffName : undefined,
          };
        }
        return it;
      });

      const taxRate = getEffectiveTaxRate(currentBranch);
      const hasTip = order.tip > 0;
      const { subtotal, tax, tip, total } = calculateOrderTotals(updatedItems, taxRate, hasTip, 0.10);

      await updateDoc(
        doc(db, 'orders', orderId),
        sanitizeFirestoreData({
          items: updatedItems,
          subtotal,
          tax,
          tip,
          total,
          updatedAt: now,
        })
      );

      if (order.tableId) {
        await updateDoc(doc(db, 'tables', order.tableId), {
          currentBillAmount: total,
          updatedAt: now,
        });
      }

      if (toggledItemName) {
        await logAuditAction({
          entityType: 'pedidos',
          entityId: orderId,
          entityName: `Pedido #${order.orderNumber}`,
          action: 'update',
          details: finalCancelState
            ? `Producto "${toggledItemName}" anulado (tachado) en Pedido #${order.orderNumber} por ${staffName}`
            : `Producto "${toggledItemName}" restaurado en Pedido #${order.orderNumber} por ${staffName}`,
        });
      }
    } catch (error) {
      console.error('Error toggling order item cancelled:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'orders');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN 4: Cobro y Facturación de Orden con Selección Parcial y Control de Ítems Pagados
  // REGLAS COLMENA:
  // - Permite seleccionar los ítems a cobrar y calcular el total de forma dinámica.
  // - Los ítems cobrados quedan marcados con paid: true.
  // - Si todos los ítems fueron cobrados, la orden pasa a 'facturado' y la mesa se libera.
  // - Si quedan ítems pendientes, la orden permanece 'abierto' para pagos posteriores.
  const closeAndPayOrder = async ({
    orderId,
    method,
    splits,
    amountPaid,
    tipAmount,
    customerName,
    customerNitOrCedula,
    selectedItemIds,
    updatedItems,
  }: {
    orderId: string;
    method: PaymentMethod;
    splits?: PaymentSplit[];
    amountPaid: number;
    tipAmount: number;
    customerName?: string;
    customerNitOrCedula?: string;
    selectedItemIds?: string[];
    updatedItems?: OrderItem[];
  }): Promise<Payment> => {
    if (actionLoading) throw new Error('Operación en proceso');
    setActionLoading(true);

    try {
      const order = orders.find((o) => o.id === orderId);
      if (!order) throw new Error('Orden no encontrada');
      if (!canUserManageOrder(order, orderViewer)) {
        throw new Error('Solo puedes cobrar tus propios pedidos.');
      }

      const now = new Date().toISOString();
      const currentItems: OrderItem[] = updatedItems || order.items || [];
      const taxRate = getEffectiveTaxRate(currentBranch);

      // Determinar los IDs seleccionados para este pago
      const effectiveSelectedIds =
        selectedItemIds && selectedItemIds.length > 0
          ? selectedItemIds
          : getInitialSelectedItemIds(currentItems);

      // Calcular montos específicos de los ítems seleccionados
      const totalsResult = calculateSelectedItemsTotals(
        currentItems,
        effectiveSelectedIds,
        tipAmount > 0,
        tipAmount,
        taxRate
      );

      const paymentSubtotal = totalsResult.subtotal;
      const paymentTax = totalsResult.tax;
      const grossPaymentTotal = totalsResult.total;
      const availableAdvance = Math.max(0, order.advanceAmount || 0);
      const advanceApplied = Math.min(grossPaymentTotal, availableAdvance);
      const paymentTotal = Math.max(0, grossPaymentTotal - advanceApplied);
      const remainingAdvance = Math.max(0, availableAdvance - advanceApplied);
      const change = Math.max(0, amountPaid - paymentTotal);

      // 1. Obtener sucursal de origen real y congelar snapshot histórico
      const docBranchId = order.branchId || currentBranchId;
      const originBranch =
        branches.find((b) => b.id === docBranchId) ||
        branches.find((b) => b.id === currentBranchId) ||
        branches[0];

      const branchSnapshot: BranchReceiptSnapshot = {
        branchId: originBranch?.id || docBranchId,
        name: originBranch?.name || 'SISTEMA COLMENA RESTAURANTE',
        nit: originBranch?.nit || '901.458.920-4',
        address: originBranch?.address || '',
        phone: originBranch?.phone || '',
        logoUrl: originBranch?.logoUrl || '',
        notes: originBranch?.notes || '',
        printConfig: originBranch?.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
        resolutionDian: originBranch?.receiptConfig?.resolutionDian || '',
        resolutionDate: originBranch?.receiptConfig?.resolutionDate || '',
        prefix: originBranch?.receiptConfig?.prefix || 'FAC-',
        footerText: originBranch?.receiptConfig?.footerText || '¡Gracias por su visita!',
        issuedAt: now,
      };

      // 2. Crear documento de pago con los ítems cobrados
      const paymentId = `pay-${Date.now()}`;
      const payment: Payment = {
        id: paymentId,
        branchId: docBranchId,
        orderId: order.id,
        orderNumber: order.orderNumber,
        shiftId: activeShift ? activeShift.id : 'sin-turno-activo',
        method,
        splits: splits || [],
        amountPaid,
        subtotal: paymentSubtotal,
        tax: paymentTax,
        tipAmount,
        total: paymentTotal,
        advanceApplied: advanceApplied > 0 ? advanceApplied : undefined,
        change,
        cashierId: currentUser?.id || (userRole === 'cajero' ? 'usr-cajero' : 'usr-staff'),
        cashierName: currentUser?.fullName?.trim() || staffName,
        customerName: customerName || order.customerName,
        customerNitOrCedula: customerNitOrCedula || order.customerDocument || '222222222222',
        createdAt: now,
        branchSnapshot,
        items: totalsResult.selectedItems,
        selectedItemIds: effectiveSelectedIds,
      };

      await setDoc(doc(db, 'payments', paymentId), sanitizeFirestoreData(payment));
      if (lastLoadedAtRef.current.payments) {
        setPayments((prev) => (prev.some((p) => p.id === paymentId) ? prev : [payment, ...prev]));
      }

      // 3. Marcar los ítems seleccionados como pagados
      const updatedOrderItems = markItemsAsPaid(currentItems, effectiveSelectedIds, paymentId, now);
      const allItemsPaid = isOrderFullyPaid(updatedOrderItems);

      // Recalcular el total global del pedido (excluyendo ítems anulados)
      const newOrderSubtotal = updatedOrderItems
        .filter((it) => !it.cancelled)
        .reduce((acc, it) => acc + it.price * it.quantity, 0);
      const newOrderTax = Math.round(newOrderSubtotal * taxRate);
      const newOrderTotal = newOrderSubtotal + newOrderTax + (order.tip || 0);

      const updatedOrderFields = {
        status: (allItemsPaid ? 'facturado' : 'abierto') as Order['status'],
        items: updatedOrderItems,
        subtotal: newOrderSubtotal,
        tax: newOrderTax,
        total: newOrderTotal,
        tip: tipAmount,
        advanceAmount: allItemsPaid ? (order.advanceAmount || 0) : remainingAdvance,
        updatedAt: now,
        branchSnapshot,
      };

      await updateDoc(doc(db, 'orders', order.id), sanitizeFirestoreData(updatedOrderFields));

      if (allItemsPaid) {
        setRealtimeActiveOrders((prev) => prev.filter((o) => o.id !== order.id));
      }
      if (lastLoadedAtRef.current.ordersHistory) {
        const updatedOrderSnapshot: Order = { ...order, ...updatedOrderFields };
        setHistoricalOrders((prev) =>
          prev.some((o) => o.id === order.id)
            ? prev.map((o) => (o.id === order.id ? updatedOrderSnapshot : o))
            : [updatedOrderSnapshot, ...prev]
        );
      }

      // 3.1 Si la cuenta quedó saldada en su totalidad, retirar sus comandas de cocina (KDS)
      if (allItemsPaid) {
        const orderComandas = comandas.filter(
          (c) => c.orderId === order.id && c.status !== 'servida' && c.status !== 'cancelada'
        );
        for (const com of orderComandas) {
          await updateDoc(doc(db, 'comandas', com.id), {
            status: 'servida',
            items: com.items.map((it) => ({ ...it, status: 'servido' as ComandaItemStatus })),
            updatedAt: now,
          });
        }
      }

      // Otorgar puntos de fidelización si el cliente está registrado
      const finalCustomerName = customerName || order.customerName;
      if (finalCustomerName) {
        const matchingCustomer = customers.find(
          (c) => c.name.toLowerCase() === finalCustomerName.toLowerCase() || (order.customerPhone && c.phone.includes(order.customerPhone))
        );
        if (matchingCustomer && DEFAULT_LOYALTY_CONFIG.isEnabled) {
          const earned = calculateEarnedPoints(paymentTotal, DEFAULT_LOYALTY_CONFIG);
          if (earned > 0) {
            const newPts = (matchingCustomer.loyaltyPoints || 0) + earned;
            const newSpent = (matchingCustomer.totalSpent || 0) + paymentTotal;
            const newVisits = (matchingCustomer.visitsCount || 0) + 1;
            await updateDoc(doc(db, 'customers', matchingCustomer.id), {
              loyaltyPoints: newPts,
              totalSpent: newSpent,
              visitsCount: newVisits,
            });
            setCustomers((prev) =>
              prev.map((c) =>
                c.id === matchingCustomer.id
                  ? { ...c, loyaltyPoints: newPts, totalSpent: newSpent, visitsCount: newVisits }
                  : c
              )
            );

            const txRef = doc(collection(db, 'loyaltyTransactions'));
            const tx: LoyaltyTransaction = {
              id: txRef.id,
              branchId: currentBranchId,
              customerId: matchingCustomer.id,
              customerName: matchingCustomer.name,
              type: 'acumulacion',
              points: earned,
              reason: `Acumulación por pago de pedido #${order.orderNumber}`,
              orderId: order.id,
              userId: staffName,
              userName: staffName,
              createdAt: now,
            };
            await setDoc(txRef, tx);
            if (lastLoadedAtRef.current.loyaltyTransactions) {
              setLoyaltyTransactions((prev) => [tx, ...prev]);
            }
          }
        }
      }

      // 4. Si es mesa y se pagaron todos los ítems, liberarla a 'libre'
      if (order.tableId) {
        if (allItemsPaid) {
          await updateDoc(doc(db, 'tables', order.tableId), {
            status: 'libre',
            currentOrderId: null,
            assignedWaiterName: null,
            openedAt: null,
            currentBillAmount: 0,
            hasOpenTab: false,
            updatedAt: now,
          });
        } else {
          // Si quedan ítems pendientes, calcular saldo restante de la mesa
          const remainingItems = updatedOrderItems.filter((it) => !it.paid && !it.cancelled);
          const remainingSubtotal = remainingItems.reduce((acc, it) => acc + it.price * it.quantity, 0);
          const remainingTotal = remainingSubtotal + Math.round(remainingSubtotal * taxRate);
          await updateDoc(doc(db, 'tables', order.tableId), {
            currentBillAmount: remainingTotal,
            updatedAt: now,
          });
        }
      }

      // 5. Si hay turno de caja abierto, acumular los ingresos del pago actual
      if (activeShift) {
        let addCash = 0;
        let addCard = 0;
        let addTransfer = 0;

        const classifyBucket = (mId: string): 'cash' | 'card' | 'transfer' => {
          const norm = (mId || '').toLowerCase();
          const matchedPm = paymentMethods.find(
            (pm) =>
              pm.id.toLowerCase() === norm ||
              pm.name.toLowerCase().replace(/\s+/g, '_') === norm ||
              pm.name.toLowerCase() === norm
          );
          if (matchedPm) {
            if (matchedPm.category === 'efectivo' || matchedPm.isCashType) return 'cash';
            if (matchedPm.category === 'tarjeta') return 'card';
            return 'transfer';
          }
          if (norm.includes('efectivo') || norm.includes('caja')) return 'cash';
          if (norm.includes('tarjeta') || norm.includes('datafono') || norm.includes('datáfono')) return 'card';
          return 'transfer';
        };

        if (method === 'mixto' && splits && splits.length > 0) {
          for (const s of splits) {
            const bucket = classifyBucket(s.method);
            if (bucket === 'cash') addCash += s.amount;
            else if (bucket === 'card') addCard += s.amount;
            else addTransfer += s.amount;
          }
        } else {
          const bucket = classifyBucket(method);
          if (bucket === 'cash') addCash = paymentTotal;
          else if (bucket === 'card') addCard = paymentTotal;
          else addTransfer = paymentTotal;
        }

        const newSalesCash = (activeShift.salesCash || 0) + addCash;
        const newSalesCard = (activeShift.salesCard || 0) + addCard;
        const newSalesTransfer = (activeShift.salesTransfer || 0) + addTransfer;

        const balance = calculateCashBalance(
          activeShift.initialCash,
          newSalesCash,
          activeShift.inflowCash,
          activeShift.outflowCash,
          activeShift.actualCash
        );

        await updateDoc(doc(db, 'cashShifts', activeShift.id), {
          salesCash: newSalesCash,
          salesCard: newSalesCard,
          salesTransfer: newSalesTransfer,
          expectedCash: balance.expectedCash,
        });
      }

      return payment;
    } catch (error) {
      console.error('Error in closeAndPayOrder:', error);
      handleFirestoreError(error, OperationType.WRITE, 'payments');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN 5: Apertura de Turno de Caja
  const openCashShift = async (initialCash: number, notes?: string) => {
    try {
      const now = new Date().toISOString();
      const shiftId = `shift-${Date.now()}`;
      const initialBaseEntry = {
        id: `base-${Date.now()}`,
        amount: initialCash,
        reason: notes || 'Base inicial de apertura',
        createdAt: now,
        userName: staffName,
      };
      const newShift: CashShift = {
        id: shiftId,
        branchId: currentBranchId,
        cashierId: userRole,
        cashierName: staffName,
        openedAt: now,
        closedAt: null,
        initialCash,
        baseEntries: [initialBaseEntry],
        salesCash: 0,
        salesCard: 0,
        salesTransfer: 0,
        inflowCash: 0,
        outflowCash: 0,
        expectedCash: initialCash,
        actualCash: null,
        difference: null,
        status: 'abierto',
        notes: notes || 'Apertura de turno',
      };
      await setDoc(doc(db, 'cashShifts', shiftId), newShift);
    } catch (error) {
      console.error('Error opening shift:', error);
      handleFirestoreError(error, OperationType.CREATE, 'cashShifts');
    }
  };

  // OPERACIÓN 5.1: Registrar Base de Caja (si no hay turno abierto, lo inicia automáticamente)
  const addCashBase = async (amount: number, reason: string) => {
    const cleanReason = reason.trim() || 'Base de caja';
    if (!activeShift) {
      await openCashShift(amount, cleanReason);
      return;
    }
    try {
      const now = new Date().toISOString();
      const baseEntry = {
        id: `base-${Date.now()}`,
        amount,
        reason: cleanReason,
        createdAt: now,
        userName: staffName,
      };
      const newInitial = (activeShift.initialCash || 0) + amount;
      const existingEntries = activeShift.baseEntries || [];
      const balance = calculateCashBalance(
        newInitial,
        activeShift.salesCash,
        activeShift.inflowCash,
        activeShift.outflowCash,
        activeShift.actualCash
      );

      await updateDoc(doc(db, 'cashShifts', activeShift.id), {
        initialCash: newInitial,
        baseEntries: [...existingEntries, baseEntry],
        expectedCash: balance.expectedCash,
      });
    } catch (error) {
      console.error('Error adding cash base:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'cashShifts');
    }
  };

  // OPERACIÓN 5.2: Editar Base de Caja Registrada
  const updateCashBase = async (baseId: string, newAmount: number, newReason: string) => {
    if (!activeShift) throw new Error('No hay un turno de caja abierto en esta sucursal');
    try {
      const entries = activeShift.baseEntries || [];
      const updatedEntries = entries.map((b) => (b.id === baseId ? { ...b, amount: newAmount, reason: newReason } : b));
      const totalInitial = updatedEntries.reduce((acc, curr) => acc + curr.amount, 0);
      const balance = calculateCashBalance(
        totalInitial,
        activeShift.salesCash,
        activeShift.inflowCash,
        activeShift.outflowCash,
        activeShift.actualCash
      );

      await updateDoc(doc(db, 'cashShifts', activeShift.id), {
        initialCash: totalInitial,
        baseEntries: updatedEntries,
        expectedCash: balance.expectedCash,
      });
    } catch (error) {
      console.error('Error updating cash base:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'cashShifts');
    }
  };

  // OPERACIÓN 5.3: Borrar Base de Caja Registrada
  const deleteCashBase = async (baseId: string) => {
    if (!activeShift) throw new Error('No hay un turno de caja abierto en esta sucursal');
    try {
      const entries = activeShift.baseEntries || [];
      const updatedEntries = entries.filter((b) => b.id !== baseId);
      const totalInitial = updatedEntries.reduce((acc, curr) => acc + curr.amount, 0);
      const balance = calculateCashBalance(
        totalInitial,
        activeShift.salesCash,
        activeShift.inflowCash,
        activeShift.outflowCash,
        activeShift.actualCash
      );

      await updateDoc(doc(db, 'cashShifts', activeShift.id), {
        initialCash: totalInitial,
        baseEntries: updatedEntries,
        expectedCash: balance.expectedCash,
      });
    } catch (error) {
      console.error('Error deleting cash base:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'cashShifts');
    }
  };

  // OPERACIÓN 6: Cierre de Turno de Caja (Arqueo con conteo físico y cálculo de diferencias)
  const closeCashShift = async (actualCash: number, notes?: string) => {
    if (!activeShift) return;
    try {
      const now = new Date().toISOString();
      const balance = calculateCashBalance(
        activeShift.initialCash,
        activeShift.salesCash,
        activeShift.inflowCash,
        activeShift.outflowCash,
        actualCash
      );

      await updateDoc(doc(db, 'cashShifts', activeShift.id), {
        status: 'cerrado',
        closedAt: now,
        actualCash,
        difference: balance.difference,
        notes: notes ? `${activeShift.notes || ''} | Cierre: ${notes}` : activeShift.notes,
      });
    } catch (error) {
      console.error('Error closing shift:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'cashShifts');
    }
  };

  // OPERACIÓN 7: Movimiento de Caja Menor (Ingreso / Egreso puntual)
  const addCashMovement = async (type: 'ingreso' | 'egreso', amount: number, reason: string) => {
    if (!activeShift) throw new Error('No hay un turno de caja abierto en esta sucursal');
    try {
      const now = new Date().toISOString();
      const movId = `cmov-${Date.now()}`;
      const mov: CashMovement = {
        id: movId,
        branchId: currentBranchId,
        shiftId: activeShift.id,
        type,
        amount,
        reason,
        userId: userRole,
        userName: staffName,
        createdAt: now,
      };
      await setDoc(doc(db, 'cashMovements', movId), mov);

      const newInflows = type === 'ingreso' ? (activeShift.inflowCash || 0) + amount : activeShift.inflowCash;
      const newOutflows = type === 'egreso' ? (activeShift.outflowCash || 0) + amount : activeShift.outflowCash;

      const balance = calculateCashBalance(
        activeShift.initialCash,
        activeShift.salesCash,
        newInflows,
        newOutflows,
        activeShift.actualCash
      );

      await updateDoc(doc(db, 'cashShifts', activeShift.id), {
        inflowCash: newInflows,
        outflowCash: newOutflows,
        expectedCash: balance.expectedCash,
      });
    } catch (error) {
      console.error('Error adding cash movement:', error);
      handleFirestoreError(error, OperationType.CREATE, 'cashMovements');
    }
  };

  // OPERACIÓN 7.1: Registrar Cuadre / Cierre de Caja completo por medios de pago activos
  const registerCashClosure = async (params: {
    rawValuesByMethodId: Record<string, string>;
    notes?: string;
  }): Promise<CashClosure> => {
    setActionLoading(true);
    try {
      const activeMethods = resolveActivePaymentMethods(paymentMethods);
      const validation = validateCashClosureInputs(params.rawValuesByMethodId, activeMethods);
      if (!validation.isValid) {
        throw new Error(validation.error || 'Valores inválidos para el cuadre de caja');
      }

      const now = new Date().toISOString();
      const periodStart = getLastClosureTimestamp(cashClosures);
      const periodIncomes = buildCurrentPeriodIncomes({
        sinceIso: periodStart,
        activeMethods,
        payments,
        orders,
        abonos,
        otherIncomes,
        supplierAdvanceReintegros,
        cashMovements,
        branchId: currentBranchId,
      });
      const periodDisbursements = buildCurrentPeriodDisbursements({
        sinceIso: periodStart,
        activeMethods,
        expenses,
        purchasePayments,
        supplierAdvances,
        cashMovements,
        branchId: currentBranchId,
      });

      const baseEntries = activeShift?.baseEntries || [];
      const baseTotal = activeShift ? activeShift.initialCash || 0 : 0;

      const maxSeq = cashClosures.reduce((max, c) => {
        const m = (c.consecutivo || '').match(/(\d+)$/);
        const n = m ? parseInt(m[1], 10) : 0;
        return Math.max(max, n);
      }, 0);
      const consecutivo = `CIE-${String(maxSeq + 1).padStart(4, '0')}`;
      const closureId = `cie-${Date.now()}`;

      const closureRecord = buildCashClosureRecord({
        id: closureId,
        consecutivo,
        branchId: currentBranchId,
        periodStart,
        closedAt: now,
        userId: currentUser?.id || userRole,
        userName: currentUser?.fullName?.trim() || staffName,
        notes: params.notes,
        baseTotal,
        baseEntries,
        activeMethods,
        parsedRegisteredValues: validation.parsedValues,
        incomes: periodIncomes,
        disbursements: periodDisbursements,
        closedShiftId: activeShift?.id || null,
      });

      await setDoc(doc(db, 'cashClosures', closureId), sanitizeFirestoreData(closureRecord));

      // Cerrar el turno activo (consumiendo sus bases) si existe
      if (activeShift) {
        await updateDoc(doc(db, 'cashShifts', activeShift.id), {
          status: 'cerrado',
          closedAt: now,
          actualCash: closureRecord.cashRegistered,
          difference: closureRecord.cashDifference,
          notes: params.notes
            ? `${activeShift.notes || ''} | Cierre ${consecutivo}: ${params.notes}`
            : activeShift.notes,
        });
      }

      await logAuditAction({
        entityType: 'caja',
        entityId: closureId,
        entityName: `Cierre de Caja ${consecutivo}`,
        action: 'create',
        details: `Cuadre ${consecutivo} registrado. Efectivo esperado: ${formatCOP(
          closureRecord.cashExpected
        )}, registrado: ${formatCOP(closureRecord.cashRegistered)}, diferencia: ${formatCOP(
          closureRecord.cashDifference
        )}.`,
      });

      return closureRecord;
    } catch (error) {
      console.error('Error registering cash closure:', error);
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN 7.2: Editar valores registrados de un cierre de caja existente
  const updateCashClosureValues = async (
    closureId: string,
    rawValuesByMethodId: Record<string, string>,
    notes?: string
  ): Promise<CashClosure> => {
    setActionLoading(true);
    try {
      const target = cashClosures.find((c) => c.id === closureId);
      if (!target) throw new Error('Cierre de caja no encontrado');

      const recalculated = recalculateClosureWithEditedValues(target, rawValuesByMethodId, notes);
      if (!recalculated.isValid || !recalculated.updatedClosure) {
        throw new Error(recalculated.error || 'Error validando los valores editados');
      }

      const updated = recalculated.updatedClosure;
      await updateDoc(
        doc(db, 'cashClosures', closureId),
        sanitizeFirestoreData({
          methodBalances: updated.methodBalances,
          cashExpected: updated.cashExpected,
          cashRegistered: updated.cashRegistered,
          cashDifference: updated.cashDifference,
          notes: updated.notes || null,
          updatedAt: updated.updatedAt,
        })
      );

      await logAuditAction({
        entityType: 'caja',
        entityId: closureId,
        entityName: `Cierre de Caja ${updated.consecutivo}`,
        action: 'update',
        details: `Valores editados en cierre ${updated.consecutivo}. Nuevo efectivo registrado: ${formatCOP(
          updated.cashRegistered
        )}, diferencia: ${formatCOP(updated.cashDifference)}.`,
      });

      return updated;
    } catch (error) {
      console.error('Error updating cash closure:', error);
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN 7.3: Borrar ÚNICAMENTE el último cierre de caja generado (sin afectar anteriores)
  const deleteLastCashClosure = async (closureId: string): Promise<void> => {
    setActionLoading(true);
    try {
      if (!isLastCashClosure(closureId, cashClosures)) {
        throw new Error('Solo se permite borrar el último cierre de caja registrado para no afectar cierres anteriores.');
      }

      const target = cashClosures.find((c) => c.id === closureId);
      if (!target) throw new Error('Cierre de caja no encontrado');

      await deleteDoc(doc(db, 'cashClosures', closureId));

      // Si el último cierre cerró un turno con bases y actualmente no hay turno abierto, reabrirlo
      if (target.closedShiftId && !activeShift) {
        await updateDoc(doc(db, 'cashShifts', target.closedShiftId), {
          status: 'abierto',
          closedAt: null,
          actualCash: null,
          difference: null,
        }).catch(() => {});
      }

      await logAuditAction({
        entityType: 'caja',
        entityId: closureId,
        entityName: `Cierre de Caja ${target.consecutivo}`,
        action: 'delete',
        details: `Se eliminó el último cierre de caja (${target.consecutivo}) sin afectar los cierres anteriores.`,
      });
    } catch (error) {
      console.error('Error deleting last cash closure:', error);
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN 8: Ajuste de Inventario / Entrada de compra
  const updateInventoryStock = async (
    itemId: string,
    quantity: number,
    type: 'compra_entrada' | 'ajuste_manual' | 'merma',
    reason: string
  ) => {
    try {
      const invItem = inventory.find((i) => i.id === itemId);
      if (!invItem) return;

      const now = new Date().toISOString();
      const previousStock = invItem.currentStock;
      let newStock = previousStock;

      if (type === 'compra_entrada') {
        newStock = previousStock + quantity;
      } else if (type === 'merma') {
        newStock = Math.max(0, previousStock - quantity);
      } else {
        newStock = quantity; // Ajuste directo al nuevo conteo
      }

      await updateDoc(doc(db, 'inventoryItems', itemId), {
        currentStock: newStock,
        updatedAt: now,
      });

      const movId = `mov-${Date.now()}-${itemId}`;
      const mov: InventoryMovement = {
        id: movId,
        branchId: currentBranchId,
        itemId,
        itemName: invItem.name,
        type,
        quantity: Math.abs(newStock - previousStock),
        previousStock,
        newStock,
        reason,
        userId: userRole,
        userName: staffName,
        createdAt: now,
      };
      await setDoc(doc(db, 'inventoryMovements', movId), mov);
    } catch (error) {
      console.error('Error updating inventory:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'inventoryItems');
    }
  };

  // OPERACIÓN: Crear Artículo de Inventario (Soporta vinculación con Producto de Venta y Kardex Inicial)
  const createInventoryItem = async (params: {
    name: string;
    category?: string;
    reference?: string;
    size?: string;
    color?: string;
    barcode?: string;
    controlType?: 'por_unidad' | 'por_peso' | 'por_volumen' | 'general';
    unit: InventoryUnit;
    minStock: number;
    observations?: string;
    images?: string[];
    hasInitialStock?: boolean;
    initialQuantity?: number;
    costPerUnit?: number;
    isProducible?: boolean;
    productionRecipe?: RecipeIngredient[];
    alsoCreateProduct?: boolean;
    sellingPrice?: number;
  }): Promise<string> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const itemRef = doc(collection(db, 'inventoryItems'));
      const itemId = itemRef.id;

      const initialQty = params.hasInitialStock ? (params.initialQuantity || 0) : 0;
      const unitCost = params.hasInitialStock ? (params.costPerUnit || 0) : 0;
      const totalCostVal = initialQty * unitCost;

      let linkedProductId: string | undefined = undefined;

      // 1. Si "alsoCreateProduct" es verdadero, crear el Producto comercial vinculado
      if (params.alsoCreateProduct) {
        const prodRef = doc(collection(db, 'products'));
        linkedProductId = prodRef.id;

        const defaultStationId = prepStations[0]?.id || 'st-cocina-caliente';
        const defaultStationCode = prepStations[0]?.code || 'COC_CAL';
        const defaultCategoryObj = catalogCategories.find(c => c.name.toLowerCase() === (params.category || '').toLowerCase()) || catalogCategories[0];

        const newProduct: Product = sanitizeFirestoreData({
          id: linkedProductId,
          name: params.name,
          description: `Producto comercial elaborado con ${params.name}`,
          categoryId: defaultCategoryObj?.id || 'cat-general',
          categoryName: defaultCategoryObj?.name || params.category || 'General',
          price: params.sellingPrice || 0,
          sku: params.barcode || `PRD-${Math.floor(1000 + Math.random() * 9000)}`,
          reference: params.reference,
          barcode: params.barcode,
          size: params.size,
          color: params.color,
          unit: params.unit,
          observations: params.observations,
          linkedInventoryItemId: itemId,
          images: params.images || [],
          branchId: currentBranchId,
          prepStationId: defaultStationId,
          prepStationCode: defaultStationCode,
          prepTimeMinutes: 15,
          isAvailableForSale: true,
          isAvailableForDelivery: true,
          isVisibleInMenu: true,
          status: 'activo',
          variants: [],
          modifierGroupIds: [],
          recipe: [
            {
              inventoryItemId: itemId,
              name: params.name,
              quantity: 1,
              unit: params.unit,
            },
          ],
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(prodRef, newProduct);
      }

      // 2. Crear documento de InventoryItem
      const newItem: InventoryItem = sanitizeFirestoreData({
        id: itemId,
        branchId: currentBranchId,
        name: params.name,
        category: params.category || 'General',
        reference: params.reference,
        size: params.size,
        color: params.color,
        barcode: params.barcode,
        controlType: params.controlType || 'por_unidad',
        unit: params.unit,
        currentStock: initialQty,
        minStock: params.minStock || 0,
        costPerUnit: unitCost,
        totalCost: totalCostVal,
        observations: params.observations,
        images: params.images || [],
        productionRecipe: params.productionRecipe,
        isProducible: params.isProducible,
        linkedProductId,
        createdAt: now,
        updatedAt: now,
      });

      await setDoc(itemRef, newItem);

      // 3. Si ingresa con stock inicial > 0, registrar el movimiento Kardex de entrada inicial
      if (initialQty > 0) {
        const movRef = doc(collection(db, 'inventoryMovements'));
        const newMov: InventoryMovement = {
          id: movRef.id,
          branchId: currentBranchId,
          itemId: itemId,
          itemName: params.name,
          type: 'compra_entrada',
          quantity: initialQty,
          previousStock: 0,
          newStock: initialQty,
          reason: `Inventario inicial al crear artículo (${formatCOP(unitCost)}/u)`,
          userId: userRole,
          userName: staffName,
          createdAt: now,
        };
        await setDoc(movRef, newMov);
      }

      await logAuditAction({
        entityType: 'product',
        entityId: itemId,
        entityName: params.name,
        action: 'create',
        details: `Artículo de inventario creado: "${params.name}" (${initialQty} ${params.unit} iniciales)`,
      });

      return itemId;
    } catch (error) {
      console.error('Error creating inventory item:', error);
      handleFirestoreError(error, OperationType.CREATE, 'inventoryItems');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN: Producción Interna de Artículo
  const produceInventoryItem = async (
    itemId: string,
    unitsToProduce: number,
    notes?: string
  ): Promise<void> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const targetItem = inventory.find((i) => i.id === itemId);
      if (!targetItem) throw new Error('Artículo no encontrado');
      if (!targetItem.productionRecipe || targetItem.productionRecipe.length === 0) {
        throw new Error('Este artículo no tiene una composición de producción configurada');
      }

      // Consecutivo de producción único
      const prodCode = `PROD-${String(productionLogs.length + 1).padStart(3, '0')}`;

      // 1. Verificar existencias suficientes para todos los ingredientes
      for (const ing of targetItem.productionRecipe) {
        const rawInv = inventory.find((i) => i.id === ing.inventoryItemId);
        const requiredQty = ing.quantity * unitsToProduce;
        if (!rawInv || rawInv.currentStock < requiredQty) {
          const available = rawInv ? rawInv.currentStock : 0;
          throw new Error(
            `Stock insuficiente del ingrediente "${ing.name}". Requerido: ${requiredQty} ${ing.unit}, Disponible: ${available} ${ing.unit}`
          );
        }
      }

      // 2. Descontar ingredientes e incorporar sus costos
      let totalIngredientsCost = 0;
      const consumedIngredientsSnapshot: Array<{
        inventoryItemId: string;
        name: string;
        quantityDeducted: number;
        unit: InventoryUnit;
        unitCost: number;
      }> = [];

      for (const ing of targetItem.productionRecipe) {
        const rawInv = inventory.find((i) => i.id === ing.inventoryItemId)!;
        const requiredQty = ing.quantity * unitsToProduce;
        const prevStock = rawInv.currentStock;
        const newStock = prevStock - requiredQty;
        const ingUnitCost = rawInv.costPerUnit || 0;
        totalIngredientsCost += requiredQty * ingUnitCost;

        consumedIngredientsSnapshot.push({
          inventoryItemId: rawInv.id,
          name: rawInv.name,
          quantityDeducted: requiredQty,
          unit: rawInv.unit,
          unitCost: ingUnitCost,
        });

        await updateDoc(doc(db, 'inventoryItems', rawInv.id), {
          currentStock: newStock,
          updatedAt: now,
        });

        // Registrar movimiento de salida de materia prima por producción
        const movRef = doc(collection(db, 'inventoryMovements'));
        const movOut: InventoryMovement = {
          id: movRef.id,
          branchId: currentBranchId,
          itemId: rawInv.id,
          itemName: rawInv.name,
          type: 'produccion_interna',
          quantity: requiredQty,
          previousStock: prevStock,
          newStock: newStock,
          reason: `Consumo para producción ${prodCode} (${targetItem.name})`,
          userId: userRole,
          userName: staffName,
          createdAt: now,
        };
        await setDoc(movRef, movOut);
      }

      // 3. Aumentar stock del artículo producido y recalcular costo promedio unitario
      const prevProducedStock = targetItem.currentStock;
      const newProducedStock = prevProducedStock + unitsToProduce;
      const unitCostProduced = unitsToProduce > 0 ? totalIngredientsCost / unitsToProduce : 0;
      const newUnitCost = calculateNewAverageCost(
        prevProducedStock,
        targetItem.costPerUnit || 0,
        unitsToProduce,
        unitCostProduced
      );

      await updateDoc(doc(db, 'inventoryItems', itemId), {
        currentStock: newProducedStock,
        costPerUnit: newUnitCost,
        updatedAt: now,
      });

      // Registrar movimiento de entrada del artículo producido
      const movInRef = doc(collection(db, 'inventoryMovements'));
      const movIn: InventoryMovement = {
        id: movInRef.id,
        branchId: currentBranchId,
        itemId: itemId,
        itemName: targetItem.name,
        type: 'produccion_interna',
        quantity: unitsToProduce,
        previousStock: prevProducedStock,
        newStock: newProducedStock,
        reason: `Ingreso por producción ${prodCode} (${unitsToProduce} ${targetItem.unit})`,
        userId: userRole,
        userName: staffName,
        createdAt: now,
      };
      await setDoc(movInRef, movIn);

      // 4. Crear documento del Historial de Producciones (ProductionLog)
      const logRef = doc(collection(db, 'productionLogs'));
      const newProdLog: ProductionLog = sanitizeFirestoreData({
        id: logRef.id,
        code: prodCode,
        branchId: currentBranchId,
        itemId: targetItem.id,
        itemName: targetItem.name,
        unitsProduced: unitsToProduce,
        unit: targetItem.unit,
        totalCost: totalIngredientsCost,
        unitCost: unitCostProduced,
        consumedIngredients: consumedIngredientsSnapshot,
        notes: notes?.trim() || undefined,
        status: 'completada',
        userId: userRole,
        userName: staffName,
        createdAt: now,
      });
      await setDoc(logRef, newProdLog);

      await logAuditAction({
        entityType: 'product',
        entityId: itemId,
        entityName: targetItem.name,
        action: 'create',
        details: `Producción interna ${prodCode} registrada: ${unitsToProduce} ${targetItem.unit} (Costo total: ${formatCOP(totalIngredientsCost)})`,
      });
    } catch (error) {
      console.error('Error producing inventory item:', error);
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN: Anular Producción y Revertir Stock
  const cancelProductionLog = async (productionId: string, reason?: string): Promise<void> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const prodLog = productionLogs.find((p) => p.id === productionId);
      if (!prodLog) throw new Error('Registro de producción no encontrado');
      if (prodLog.status === 'anulada') throw new Error('Esta producción ya fue anulada previamente');

      const targetItem = inventory.find((i) => i.id === prodLog.itemId);
      if (!targetItem) throw new Error('El artículo producido no existe en el inventario');

      if (targetItem.currentStock < prodLog.unitsProduced) {
        throw new Error(
          `No se puede anular la producción ${prodLog.code || ''}. El stock actual (${targetItem.currentStock} ${targetItem.unit}) es menor a la cantidad producida (${prodLog.unitsProduced} ${prodLog.unit}), indicando que parte del lote ya fue vendido o consumido.`
        );
      }

      // 1. Revertir stock del artículo producido
      const prevProducedStock = targetItem.currentStock;
      const newProducedStock = prevProducedStock - prodLog.unitsProduced;
      await updateDoc(doc(db, 'inventoryItems', targetItem.id), {
        currentStock: newProducedStock,
        updatedAt: now,
      });

      const movInRef = doc(collection(db, 'inventoryMovements'));
      await setDoc(movInRef, {
        id: movInRef.id,
        branchId: currentBranchId,
        itemId: targetItem.id,
        itemName: targetItem.name,
        type: 'ajuste_manual',
        quantity: -prodLog.unitsProduced,
        previousStock: prevProducedStock,
        newStock: newProducedStock,
        reason: `Anulación producción ${prodLog.code || ''}: ${reason || 'Anulación autorizada'}`,
        userId: userRole,
        userName: staffName,
        createdAt: now,
      });

      // 2. Revertir materias primas consumidas
      for (const ing of prodLog.consumedIngredients) {
        const rawInv = inventory.find((i) => i.id === ing.inventoryItemId);
        if (rawInv) {
          const prevRawStock = rawInv.currentStock;
          const newRawStock = prevRawStock + ing.quantityDeducted;
          await updateDoc(doc(db, 'inventoryItems', rawInv.id), {
            currentStock: newRawStock,
            updatedAt: now,
          });

          const movOutRef = doc(collection(db, 'inventoryMovements'));
          await setDoc(movOutRef, {
            id: movOutRef.id,
            branchId: currentBranchId,
            itemId: rawInv.id,
            itemName: rawInv.name,
            type: 'sobrante',
            quantity: ing.quantityDeducted,
            previousStock: prevRawStock,
            newStock: newRawStock,
            reason: `Devolución por anulación producción ${prodLog.code || ''}`,
            userId: userRole,
            userName: staffName,
            createdAt: now,
          });
        }
      }

      // 3. Marcar el registro de producción como anulado
      await updateDoc(doc(db, 'productionLogs', productionId), {
        status: 'anulada',
        cancelledAt: now,
        cancelledBy: staffName,
        cancellationReason: reason?.trim() || 'Anulación por usuario',
      });

      await logAuditAction({
        entityType: 'product',
        entityId: targetItem.id,
        entityName: targetItem.name,
        action: 'update',
        details: `Anulación de producción ${prodLog.code || ''} completada: stock revertido`,
      });
    } catch (error) {
      console.error('Error canceling production log:', error);
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN: Eliminar Artículo de Inventario (Papelera / Eliminación Suave o Permanente)
  const deleteInventoryItem = async (itemId: string, permanent: boolean = false): Promise<void> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const targetItem = inventory.find((i) => i.id === itemId);
      const itemName = targetItem?.name || itemId;

      if (permanent) {
        // Eliminación física definitiva de Firestore
        await deleteDoc(doc(db, 'inventoryItems', itemId)).catch((delErr) => {
          console.warn('Error eliminando doc inventoryItems:', delErr);
        });
        setInventory((prev) => prev.filter((i) => i.id !== itemId));

        await logAuditAction({
          entityType: 'product',
          entityId: itemId,
          entityName: itemName,
          action: 'delete',
          details: `Artículo de inventario "${itemName}" purgado permanentemente del sistema`,
        });
      } else {
        // Envío a la papelera (Soft Delete recuperable)
        await updateDoc(doc(db, 'inventoryItems', itemId), {
          isDeleted: true,
          deletedAt: now,
          deletedBy: staffName,
          updatedAt: now,
        });

        setInventory((prev) =>
          prev.map((i) => (i.id === itemId ? { ...i, isDeleted: true, deletedAt: now, deletedBy: staffName, updatedAt: now } : i))
        );

        await logAuditAction({
          entityType: 'product',
          entityId: itemId,
          entityName: itemName,
          action: 'delete',
          details: `Artículo de inventario "${itemName}" movido al espacio de eliminados / papelera`,
        });
      }
    } catch (error) {
      console.error('Error deleting inventory item:', error);
      handleFirestoreError(error, OperationType.DELETE, 'inventoryItems');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // OPERACIÓN: Recuperar / Restaurar Artículo de Inventario desde la Papelera
  const restoreInventoryItem = async (itemId: string): Promise<void> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const targetItem = inventory.find((i) => i.id === itemId);
      const itemName = targetItem?.name || itemId;

      await updateDoc(doc(db, 'inventoryItems', itemId), {
        isDeleted: false,
        deletedAt: null,
        deletedBy: null,
        updatedAt: now,
      });

      setInventory((prev) =>
        prev.map((i) => (i.id === itemId ? { ...i, isDeleted: false, deletedAt: undefined, deletedBy: undefined, updatedAt: now } : i))
      );

      await logAuditAction({
        entityType: 'product',
        entityId: itemId,
        entityName: itemName,
        action: 'update',
        details: `Artículo de inventario "${itemName}" restaurado/recuperado de la papelera`,
      });
    } catch (error) {
      console.error('Error restoring inventory item:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'inventoryItems');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // AUDITORÍA Y TRAZABILIDAD (Módulo 02)
  const logAuditAction = async ({
    entityType,
    entityId,
    entityName,
    action,
    details,
  }: {
    entityType: AuditEntityType;
    entityId: string;
    entityName: string;
    action: AuditActionType;
    details: string;
  }) => {
    try {
      const now = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      const logDoc: AuditLog = {
        id: logId,
        branchId: currentBranchId,
        entityType,
        entityId,
        entityName,
        action,
        details,
        performedBy: userRole,
        performedByName: staffName,
        timestamp: now,
      };
      await setDoc(doc(db, 'auditLogs', logId), logDoc);
      if (lastLoadedAtRef.current.auditLogs) {
        setAuditLogs((prev) => [logDoc, ...prev]);
      }
    } catch (err) {
      console.error('Error logging audit action:', err);
    }
  };

  // MÓDULO 02: Áreas y Salones
  const createArea = async (data: Omit<RestaurantArea, 'id' | 'branchId'>): Promise<string> => {
    try {
      const id = `area-${Date.now()}`;
      const newArea: RestaurantArea = {
        ...data,
        id,
        branchId: currentBranchId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await setDoc(doc(db, 'areas', id), newArea);
      await logAuditAction({
        entityType: 'area',
        entityId: id,
        entityName: newArea.name,
        action: 'create',
        details: `Salón/Área creado con orden ${newArea.order}: "${newArea.name}"`,
      });
      return id;
    } catch (error) {
      console.error('Error creating area:', error);
      handleFirestoreError(error, OperationType.CREATE, 'areas');
      throw error;
    }
  };

  const updateArea = async (id: string, data: Partial<RestaurantArea>): Promise<void> => {
    try {
      await updateDoc(doc(db, 'areas', id), {
        ...data,
        updatedAt: new Date().toISOString(),
      });
      const currentName = data.name || areas.find((a) => a.id === id)?.name || id;
      await logAuditAction({
        entityType: 'area',
        entityId: id,
        entityName: currentName,
        action: 'update',
        details: `Salón/Área actualizado: ${Object.keys(data).join(', ')}`,
      });
    } catch (error) {
      console.error('Error updating area:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'areas');
      throw error;
    }
  };

  const toggleAreaActive = async (id: string, isActive: boolean): Promise<void> => {
    try {
      await updateDoc(doc(db, 'areas', id), {
        isActive,
        updatedAt: new Date().toISOString(),
      });
      const area = areas.find((a) => a.id === id);
      await logAuditAction({
        entityType: 'area',
        entityId: id,
        entityName: area?.name || id,
        action: isActive ? 'activate' : 'deactivate',
        details: `Salón/Área ${isActive ? 'activado' : 'desactivado'} para operación`,
      });
    } catch (error) {
      console.error('Error toggling area:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'areas');
      throw error;
    }
  };

  const deleteArea = async (id: string): Promise<void> => {
    try {
      const area = areas.find((a) => a.id === id);
      const areaName = area?.name || id;

      // 1. Validar que ninguna mesa asignada a este salón esté ocupada o con pedido activo
      const areaTables = tables.filter((t) => t.areaId === id || t.zone === areaName);
      const hasActiveTable = areaTables.some((t) => {
        const hasOrder = orders.some((o) => o.tableId === t.id && o.status === 'abierto');
        return hasOrder || t.status === 'ocupada' || t.status === 'cuenta_solicitada' || t.hasOpenTab;
      });

      if (hasActiveTable) {
        throw new Error(
          `No se puede eliminar el salón "${areaName}" porque tiene mesas ocupadas o con pedidos activos en curso. Por favor finalice o traslade los pedidos antes de eliminarlo.`
        );
      }

      // 2. Reasignar mesas asociadas a otro salón disponible para no dejar mesas huérfanas
      const otherAreas = areas.filter((a) => a.id !== id);
      const fallbackArea = otherAreas.find((a) => a.isActive) || otherAreas[0] || null;

      for (const t of areaTables) {
        try {
          if (fallbackArea) {
            await updateDoc(doc(db, 'tables', t.id), {
              areaId: fallbackArea.id,
              zone: fallbackArea.name,
              updatedAt: new Date().toISOString(),
            });
          } else {
            await updateDoc(doc(db, 'tables', t.id), {
              areaId: 'general',
              zone: 'General',
              updatedAt: new Date().toISOString(),
            });
          }
        } catch (tableErr) {
          console.warn(`Error reasignando mesa ${t.id} tras eliminar salón:`, tableErr);
        }
      }

      // 3. Eliminar permanentemente de Firestore (con deleteDoc y fallback)
      await deleteDoc(doc(db, 'areas', id)).catch(async (delErr) => {
        console.warn('deleteDoc areas falló, intentando soft-delete:', delErr);
        await updateDoc(doc(db, 'areas', id), { isActive: false, isDeleted: true });
      });

      // 4. Actualizar estado local reactivo inmediatamente
      setAreas((prev) => prev.filter((a) => a.id !== id));
      if (fallbackArea) {
        setTables((prev) =>
          prev.map((t) =>
            t.areaId === id || t.zone === areaName
              ? { ...t, areaId: fallbackArea.id, zone: fallbackArea.name }
              : t
          )
        );
      } else {
        setTables((prev) =>
          prev.map((t) =>
            t.areaId === id || t.zone === areaName
              ? { ...t, areaId: 'general', zone: 'General' }
              : t
          )
        );
      }

      await logAuditAction({
        entityType: 'area',
        entityId: id,
        entityName: areaName,
        action: 'delete',
        details: `Salón/Espacio "${areaName}" eliminado del restaurante. ${
          areaTables.length > 0
            ? `${areaTables.length} mesas fueron reasignadas a "${fallbackArea ? fallbackArea.name : 'General'}"`
            : 'Sin mesas asociadas'
        }`,
      });
    } catch (error) {
      console.error('Error deleting area:', error);
      handleFirestoreError(error, OperationType.DELETE, 'areas');
      throw error;
    }
  };

  // MÓDULO 02: Mesas
  const createTable = async (data: Omit<Table, 'id' | 'branchId'>): Promise<string> => {
    try {
      const id = `tab-${Date.now()}`;
      const areaName = areas.find((a) => a.id === data.areaId)?.name || data.zone || 'Salón Principal';
      const newTable: Table = {
        ...data,
        id,
        branchId: currentBranchId,
        zone: areaName,
        name: data.name || `Mesa ${data.number}`,
        status: data.status || 'libre',
        isActive: data.isActive !== undefined ? data.isActive : true,
        hasOpenTab: false,
        currentBillAmount: 0,
        updatedAt: new Date().toISOString(),
      };
      await setDoc(doc(db, 'tables', id), newTable);
      await logAuditAction({
        entityType: 'table',
        entityId: id,
        entityName: newTable.name || `Mesa ${newTable.number}`,
        action: 'create',
        details: `Mesa #${newTable.number} registrada en ${areaName} (Capacidad: ${newTable.capacity} comensales)`,
      });
      return id;
    } catch (error) {
      console.error('Error creating table:', error);
      handleFirestoreError(error, OperationType.CREATE, 'tables');
      throw error;
    }
  };

  const updateTable = async (id: string, data: Partial<Table>): Promise<void> => {
    try {
      const updatePayload: Record<string, any> = {
        ...data,
        updatedAt: new Date().toISOString(),
      };
      if (data.areaId) {
        const area = areas.find((a) => a.id === data.areaId);
        if (area) {
          updatePayload.zone = area.name;
        }
      }
      await updateDoc(doc(db, 'tables', id), updatePayload);
      setTables((prev) =>
        prev.map((t) => (t.id === id ? { ...t, ...updatePayload } : t))
      );
      const existing = tables.find((t) => t.id === id);
      await logAuditAction({
        entityType: 'table',
        entityId: id,
        entityName: existing?.name || `Mesa ${existing?.number || id}`,
        action: 'update',
        details: `Datos de mesa modificados: ${Object.keys(data).join(', ')}`,
      });
    } catch (error) {
      console.error('Error updating table:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'tables');
      throw error;
    }
  };

  const deleteTable = async (id: string): Promise<void> => {
    try {
      const existing = tables.find((t) => t.id === id);
      const tableName = existing?.name || (existing?.number ? `Mesa #${existing.number}` : id);

      // 1. Validar que la mesa no esté ocupada ni tenga pedidos en curso
      const hasActiveOrder = orders.some(
        (o) => o.tableId === id && o.status === 'abierto'
      );
      if (hasActiveOrder || existing?.status === 'ocupada' || existing?.status === 'cuenta_solicitada' || existing?.hasOpenTab) {
        throw new Error(
          `No se puede eliminar la ${tableName} porque se encuentra ocupada o tiene un pedido activo en curso.`
        );
      }

      // 2. Eliminar permanentemente de Firestore (con deleteDoc y fallback seguro)
      await deleteDoc(doc(db, 'tables', id)).catch(async (delErr) => {
        console.warn('deleteDoc tables falló, intentando soft-delete:', delErr);
        await updateDoc(doc(db, 'tables', id), { isActive: false, isDeleted: true });
      });

      // 3. Actualizar estado local reactivo inmediatamente
      setTables((prev) => prev.filter((t) => t.id !== id));

      await logAuditAction({
        entityType: 'table',
        entityId: id,
        entityName: tableName,
        action: 'delete',
        details: `Mesa ${tableName} eliminada permanentemente del sistema`,
      });
    } catch (error) {
      console.error('Error deleting table:', error);
      handleFirestoreError(error, OperationType.DELETE, 'tables');
      throw error;
    }
  };

  const setTableStatus = async (
    tableId: string,
    status: TableStatus,
    extra?: { waiterId?: string; waiterName?: string; partySize?: number }
  ): Promise<void> => {
    try {
      const currentTable = tables.find((t) => t.id === tableId);
      const updatePayload: Record<string, any> = {
        status,
        updatedAt: new Date().toISOString(),
      };

      if (status === 'ocupada') {
        if (!currentTable?.occupiedSince) {
          updatePayload.occupiedSince = new Date().toISOString();
        }
        if (extra?.waiterId) updatePayload.assignedWaiterId = extra.waiterId;
        if (extra?.waiterName) updatePayload.assignedWaiterName = extra.waiterName;
        if (extra?.partySize) updatePayload.partySize = extra.partySize;
      } else if (status === 'libre') {
        updatePayload.occupiedSince = null;
        updatePayload.assignedWaiterId = null;
        updatePayload.assignedWaiterName = null;
        updatePayload.partySize = null;
        updatePayload.currentOrderId = null;
        updatePayload.currentBillAmount = 0;
        updatePayload.hasOpenTab = false;
      } else if (status === 'limpieza') {
        updatePayload.currentOrderId = null;
        updatePayload.currentBillAmount = 0;
        updatePayload.hasOpenTab = false;
      }

      await updateDoc(doc(db, 'tables', tableId), updatePayload);
      await logAuditAction({
        entityType: 'table',
        entityId: tableId,
        entityName: currentTable?.name || `Mesa ${currentTable?.number || tableId}`,
        action: 'status_change',
        details: `Estado cambiado de "${currentTable?.status || 'desconocido'}" a "${status}"`,
      });
    } catch (error) {
      console.error('Error updating table status:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'tables');
      throw error;
    }
  };

  const liberateTable = async (tableId: string, toCleaning: boolean = true): Promise<void> => {
    try {
      const currentTable = tables.find((t) => t.id === tableId);
      const newStatus: TableStatus = toCleaning ? 'limpieza' : 'libre';
      await updateDoc(doc(db, 'tables', tableId), {
        status: newStatus,
        occupiedSince: null,
        assignedWaiterId: null,
        assignedWaiterName: null,
        partySize: null,
        currentOrderId: null,
        currentBillAmount: 0,
        hasOpenTab: false,
        updatedAt: new Date().toISOString(),
      });
      await logAuditAction({
        entityType: 'table',
        entityId: tableId,
        entityName: currentTable?.name || `Mesa ${currentTable?.number || tableId}`,
        action: 'status_change',
        details: `Mesa liberada -> Nuevo estado: ${newStatus === 'limpieza' ? 'Pendiente de limpieza' : 'Libre'}`,
      });
    } catch (error) {
      console.error('Error liberating table:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'tables');
      throw error;
    }
  };

  // MÓDULO 02: Estaciones Operativas
  const createPrepStation = async (data: Omit<PrepStation, 'id' | 'branchId'>): Promise<string> => {
    try {
      const id = `st-${Date.now()}`;
      const newStation: PrepStation = {
        ...data,
        id,
        branchId: currentBranchId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await setDoc(doc(db, 'prepStations', id), newStation);
      await logAuditAction({
        entityType: 'prep_station',
        entityId: id,
        entityName: newStation.name,
        action: 'create',
        details: `Estación operativa creada: [${newStation.code}] "${newStation.name}"`,
      });
      return id;
    } catch (error) {
      console.error('Error creating prep station:', error);
      handleFirestoreError(error, OperationType.CREATE, 'prepStations');
      throw error;
    }
  };

  const updatePrepStation = async (id: string, data: Partial<PrepStation>): Promise<void> => {
    try {
      await updateDoc(doc(db, 'prepStations', id), {
        ...data,
        updatedAt: new Date().toISOString(),
      });
      const station = prepStations.find((s) => s.id === id);
      await logAuditAction({
        entityType: 'prep_station',
        entityId: id,
        entityName: data.name || station?.name || id,
        action: 'update',
        details: `Estación operativa actualizada: ${Object.keys(data).join(', ')}`,
      });
    } catch (error) {
      console.error('Error updating prep station:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'prepStations');
      throw error;
    }
  };

  const togglePrepStationActive = async (id: string, isActive: boolean): Promise<void> => {
    try {
      await updateDoc(doc(db, 'prepStations', id), {
        isActive,
        updatedAt: new Date().toISOString(),
      });
      const station = prepStations.find((s) => s.id === id);
      await logAuditAction({
        entityType: 'prep_station',
        entityId: id,
        entityName: station?.name || id,
        action: isActive ? 'activate' : 'deactivate',
        details: `Estación operativa ${isActive ? 'activada' : 'desactivada'}`,
      });
    } catch (error) {
      console.error('Error toggling prep station:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'prepStations');
      throw error;
    }
  };

  const updateTableStatus = async (tableId: string, status: TableStatus) => {
    await setTableStatus(tableId, status);
  };

  // ==========================================
  // MÓDULO 03: PRODUCTOS Y MENÚ GASTRONÓMICO
  // ==========================================

  const createProduct = async (
    data: Omit<Product, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<string> => {
    try {
      setActionLoading(true);
      const newRef = doc(collection(db, 'products'));
      const id = newRef.id;
      const now = new Date().toISOString();

      const newProduct: Product = sanitizeFirestoreData({
        ...data,
        id,
        createdAt: now,
        updatedAt: now,
      });

      await setDoc(newRef, newProduct);

      // Sincronizar con menuItems para POS, pedidos y cocina KDS
      const stationMap: Record<string, any> = {
        'st-parrilla': 'parrilla',
        'st-bar-bebidas': 'bar_bebidas',
        'st-postres': 'postres',
        'st-cocina-fria': 'cocina_caliente',
        'st-cocina-caliente': 'cocina_caliente',
      };

      const menuItemPayload: MenuItem = sanitizeFirestoreData({
        id,
        name: newProduct.name,
        description: newProduct.description,
        categoryId: newProduct.categoryId,
        price: newProduct.price,
        station: stationMap[newProduct.prepStationId] || 'cocina_caliente',
        prepTimeMinutes: newProduct.prepTimeMinutes,
        recipe: newProduct.recipe || [],
        isAvailable: newProduct.isAvailableForSale && newProduct.status === 'activo',
        image: newProduct.images?.[0] || '',
        sku: newProduct.sku,
        branchId: newProduct.branchId,
        prepStationId: newProduct.prepStationId,
        variants: newProduct.variants || [],
        isCombo: Boolean(newProduct.isCombo),
        comboConfig: newProduct.comboConfig,
      });

      await setDoc(doc(db, 'menuItems', id), menuItemPayload, { merge: true });

      setProducts((prev) => [...prev.filter((p) => p.id !== id), newProduct]);
      setMenuItems((prev) => [...prev.filter((m) => m.id !== id), menuItemPayload]);

      await logAuditAction({
        entityType: 'product',
        entityId: id,
        entityName: newProduct.name,
        action: 'create',
        details: `Producto creado: SKU ${newProduct.sku}, Precio: $${newProduct.price.toLocaleString('es-CO')} COP`,
      });

      return id;
    } catch (error) {
      console.error('Error creating product:', error);
      handleFirestoreError(error, OperationType.CREATE, 'products');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const importProductsFromExcel = async (
    rawRows: Array<Record<string, unknown>>
  ): Promise<{
    createdCount: number;
    createdCategoriesCount: number;
    skippedDuplicates: string[];
    skippedEmpty: number;
  }> => {
    try {
      setActionLoading(true);
      const existingNames = products.map((p) => p.name);
      const { toCreate, skippedDuplicates, skippedEmpty } = parseExcelProductRows(
        rawRows,
        existingNames
      );

      if (toCreate.length === 0) {
        return {
          createdCount: 0,
          createdCategoriesCount: 0,
          skippedDuplicates,
          skippedEmpty,
        };
      }

      const categoryMap = new Map<string, Category>();
      for (const cat of catalogCategories) {
        categoryMap.set(normalizeTextKey(cat.name), cat);
      }

      const newlyCreatedCategories: Category[] = [];
      const newlyCreatedMenuCategories: MenuCategory[] = [];
      let nextCatOrder = catalogCategories.length + 1;

      const stationMap: Record<string, any> = {
        'st-parrilla': 'parrilla',
        'st-bar-bebidas': 'bar_bebidas',
        'st-postres': 'postres',
        'st-cocina-fria': 'cocina_caliente',
        'st-cocina-caliente': 'cocina_caliente',
      };

      const inferStationId = (catName: string): string => {
        const k = normalizeTextKey(catName);
        if (
          k.includes('bebida') ||
          k.includes('jugo') ||
          k.includes('bar') ||
          k.includes('gaseosa') ||
          k.includes('limonada') ||
          k.includes('cerveza') ||
          k.includes('coctel')
        ) {
          const found = prepStations.find((s) => s.id === 'st-bar-bebidas' || normalizeTextKey(s.name).includes('bar') || normalizeTextKey(s.name).includes('bebida'));
          if (found) return found.id;
          return 'st-bar-bebidas';
        }
        if (k.includes('postre') || k.includes('helado') || k.includes('dulce')) {
          const found = prepStations.find((s) => s.id === 'st-postres' || normalizeTextKey(s.name).includes('postre'));
          if (found) return found.id;
          return 'st-postres';
        }
        if (
          k.includes('parrilla') ||
          k.includes('asado') ||
          k.includes('carne') ||
          k.includes('hamburguesa') ||
          k.includes('costilla') ||
          k.includes('churrasco')
        ) {
          const found = prepStations.find((s) => s.id === 'st-parrilla' || normalizeTextKey(s.name).includes('parrilla'));
          if (found) return found.id;
          return 'st-parrilla';
        }
        return prepStations[0]?.id || 'st-cocina-caliente';
      };

      const newlyCreatedProducts: Product[] = [];
      const newlyCreatedMenuItems: MenuItem[] = [];
      const now = new Date().toISOString();

      for (let idx = 0; idx < toCreate.length; idx++) {
        const row = toCreate[idx];
        const catKey = normalizeTextKey(row.categoryName);
        let categoryObj = categoryMap.get(catKey);

        if (!categoryObj) {
          const catRef = doc(collection(db, 'categories'));
          const catId = catRef.id;
          categoryObj = {
            id: catId,
            name: row.categoryName,
            description: `Categoría importada desde Excel: ${row.categoryName}`,
            order: nextCatOrder++,
            isActive: true,
            isVisibleInMenu: true,
            icon: 'Utensils',
            createdAt: now,
          };
          await setDoc(catRef, categoryObj, { merge: true });
          const menuCat: MenuCategory = {
            id: catId,
            name: row.categoryName,
            order: categoryObj.order,
            icon: 'Utensils',
          };
          await setDoc(doc(db, 'menuCategories', catId), menuCat, { merge: true }).catch(() => {});
          categoryMap.set(catKey, categoryObj);
          newlyCreatedCategories.push(categoryObj);
          newlyCreatedMenuCategories.push(menuCat);
        }

        const prodRef = doc(collection(db, 'products'));
        const prodId = prodRef.id;
        const prefix =
          row.categoryName
            .replace(/[^a-zA-Z0-9]/g, '')
            .toUpperCase()
            .slice(0, 3) || 'PRD';
        const sku = `${prefix}-${String(products.length + idx + 101).padStart(3, '0')}`;
        const prepStationId = inferStationId(row.categoryName);

        const newProduct: Product = sanitizeFirestoreData({
          id: prodId,
          name: row.name,
          description: row.description,
          categoryId: categoryObj.id,
          categoryName: categoryObj.name,
          price: row.price,
          sku,
          reference: '',
          barcode: '',
          size: '',
          color: '',
          unit: 'und',
          observations: row.priceStatus ? `Estado del precio: ${row.priceStatus}` : '',
          images: [],
          branchId: 'all',
          prepStationId,
          prepTimeMinutes: 15,
          isAvailableForSale: row.status === 'activo',
          isAvailableForDelivery: true,
          isVisibleInMenu: true,
          status: row.status,
          variants: [],
          modifierGroupIds: [],
          featureGroups: [],
          recipe: [],
          isCombo: false,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(prodRef, newProduct, { merge: true });

        const menuItemPayload: MenuItem = sanitizeFirestoreData({
          id: prodId,
          name: newProduct.name,
          description: newProduct.description,
          categoryId: newProduct.categoryId,
          price: newProduct.price,
          station: stationMap[prepStationId] || 'cocina_caliente',
          prepTimeMinutes: newProduct.prepTimeMinutes,
          recipe: [],
          isAvailable: newProduct.isAvailableForSale && newProduct.status === 'activo',
          image: '',
          sku: newProduct.sku,
          branchId: 'all',
          prepStationId,
          variants: [],
          isCombo: false,
        });

        await setDoc(doc(db, 'menuItems', prodId), menuItemPayload, { merge: true }).catch(() => {});

        newlyCreatedProducts.push(newProduct);
        newlyCreatedMenuItems.push(menuItemPayload);
      }

      if (newlyCreatedCategories.length > 0) {
        setCatalogCategories((prev) => {
          const existingIds = new Set(prev.map((c) => c.id));
          const uniqueNew = newlyCreatedCategories.filter((c) => !existingIds.has(c.id));
          return [...prev, ...uniqueNew];
        });
        setCategories((prev) => {
          const existingIds = new Set(prev.map((c) => c.id));
          const uniqueNew = newlyCreatedMenuCategories.filter((c) => !existingIds.has(c.id));
          return [...prev, ...uniqueNew];
        });
      }

      if (newlyCreatedProducts.length > 0) {
        setProducts((prev) => {
          const existingIds = new Set(prev.map((p) => p.id));
          const uniqueNew = newlyCreatedProducts.filter((p) => !existingIds.has(p.id));
          return [...prev, ...uniqueNew];
        });
        setMenuItems((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const uniqueNew = newlyCreatedMenuItems.filter((m) => !existingIds.has(m.id));
          return [...prev, ...uniqueNew];
        });
      }

      await logAuditAction({
        entityType: 'product',
        entityId: 'excel-import',
        entityName: 'Importación Masiva Excel',
        action: 'create',
        details: `Importación desde Excel: ${newlyCreatedProducts.length} productos agregados, ${newlyCreatedCategories.length} categorías nuevas, ${skippedDuplicates.length} duplicados omitidos`,
      });

      return {
        createdCount: newlyCreatedProducts.length,
        createdCategoriesCount: newlyCreatedCategories.length,
        skippedDuplicates,
        skippedEmpty,
      };
    } catch (error) {
      console.error('Error importing products from Excel:', error);
      handleFirestoreError(error, OperationType.CREATE, 'products');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const updateProduct = async (id: string, data: Partial<Product>): Promise<void> => {
    try {
      setActionLoading(true);
      const now = new Date().toISOString();
      await setDoc(doc(db, 'products', id), sanitizeFirestoreData({
        ...data,
        updatedAt: now,
      }), { merge: true });

      // Sincronizar con menuItems
      const menuItemUpdate: Record<string, any> = { id };
      if (data.name !== undefined) menuItemUpdate.name = data.name;
      if (data.description !== undefined) menuItemUpdate.description = data.description;
      if (data.price !== undefined) menuItemUpdate.price = data.price;
      if (data.categoryId !== undefined) menuItemUpdate.categoryId = data.categoryId;
      if (data.prepTimeMinutes !== undefined) menuItemUpdate.prepTimeMinutes = data.prepTimeMinutes;
      if (data.images !== undefined && data.images.length > 0) menuItemUpdate.image = data.images[0];
      if (data.sku !== undefined) menuItemUpdate.sku = data.sku;
      if (data.variants !== undefined) menuItemUpdate.variants = data.variants;
      if (data.status !== undefined || data.isAvailableForSale !== undefined) {
        menuItemUpdate.isAvailable =
          (data.status !== undefined ? data.status === 'activo' : true) &&
          (data.isAvailableForSale !== undefined ? data.isAvailableForSale : true);
      }
      if (Object.keys(menuItemUpdate).length > 1) {
        await setDoc(doc(db, 'menuItems', id), menuItemUpdate, { merge: true }).catch((err) => {
          console.warn('Sync to menuItems skipped:', err);
        });
      }

      const prod = products.find((p) => p.id === id);
      await logAuditAction({
        entityType: 'product',
        entityId: id,
        entityName: data.name || prod?.name || id,
        action: 'update',
        details: `Producto modificado: campos [${Object.keys(data).join(', ')}]`,
      });
    } catch (error) {
      console.error('Error updating product:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'products');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const deleteProduct = async (id: string): Promise<void> => {
    try {
      if (id === 'prod-almuerzo-del-dia' || id.includes('almuerzo-del-dia')) {
        console.warn('El producto Almuerzo del Día está protegido por el sistema y no puede ser eliminado.');
        throw new Error('El producto Almuerzo del Día está protegido por el sistema y no puede ser eliminado.');
      }
      setActionLoading(true);
      const prod = products.find((p) => p.id === id);
      const prodName = prod?.name || id;

      // 1. Eliminar permanentemente de Firestore
      await deleteDoc(doc(db, 'products', id)).catch((delErr) => {
        console.warn('Error eliminando doc products:', delErr);
      });
      await deleteDoc(doc(db, 'menuItems', id)).catch(() => {});

      // 2. Actualizar estado local inmediatamente para reactividad instantánea
      setProducts((prev) => prev.filter((p) => p.id !== id));
      setMenuItems((prev) => prev.filter((m) => m.id !== id));

      await logAuditAction({
        entityType: 'product',
        entityId: id,
        entityName: prodName,
        action: 'delete',
        details: `Producto "${prodName}" eliminado permanentemente del sistema`,
      });
    } catch (error) {
      console.error('Error deleting product:', error);
      handleFirestoreError(error, OperationType.DELETE, 'products');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const toggleProductStatus = async (id: string, status: ProductStatus): Promise<void> => {
    try {
      setActionLoading(true);
      await setDoc(doc(db, 'products', id), {
        status,
        isAvailableForSale: status === 'activo',
        updatedAt: new Date().toISOString(),
      }, { merge: true });
      await setDoc(doc(db, 'menuItems', id), {
        isAvailable: status === 'activo',
      }, { merge: true }).catch((err) => {
        console.warn('Sync to menuItems skipped:', err);
      });
      const prod = products.find((p) => p.id === id);
      await logAuditAction({
        entityType: 'product',
        entityId: id,
        entityName: prod?.name || id,
        action: 'status_change',
        details: `Estado operativo cambiado a: ${status.toUpperCase()}`,
      });
    } catch (error) {
      console.error('Error toggling product status:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'products');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  // ==========================================
  // CONFIGURACIÓN DE "ALMUERZO DEL DÍA" (MENÚ DEL DÍA)
  // ==========================================
  const dailyMenuProduct: Product = useMemo(() => {
    const found = products.find((p) => p.id === 'prod-almuerzo-del-dia' || p.isDailyMenu);
    return found || DEFAULT_DAILY_MENU_PRODUCT;
  }, [products]);

  const saveDailyMenuConfig = async (params: {
    name: string;
    price: number;
    isVisible: boolean;
    featureGroups: ModifierGroup[];
  }): Promise<void> => {
    try {
      setActionLoading(true);
      const now = new Date().toISOString();
      const prodId = 'prod-almuerzo-del-dia';
      const cleanName = params.name.trim() || 'Menú del Día';
      const cleanPrice = Math.max(0, Math.round(params.price || 0));

      const updatedProductData: Partial<Product> = {
        id: prodId,
        name: cleanName,
        categoryId: 'cat-menu-del-dia',
        categoryName: 'Menú del Día',
        price: cleanPrice,
        isVisibleInMenu: params.isVisible,
        isAvailableForSale: params.isVisible,
        isDailyMenu: true,
        status: params.isVisible ? 'activo' : 'inactivo',
        featureGroups: params.featureGroups,
        updatedAt: now,
      };

      // 1. Guardar o actualizar en products
      await setDoc(
        doc(db, 'products', prodId),
        sanitizeFirestoreData({
          ...DEFAULT_DAILY_MENU_PRODUCT,
          ...dailyMenuProduct,
          ...updatedProductData,
        }),
        { merge: true }
      );

      // 2. Sincronizar con menuItems para POS y cocina
      await setDoc(
        doc(db, 'menuItems', prodId),
        sanitizeFirestoreData({
          id: prodId,
          name: cleanName,
          description: dailyMenuProduct.description || DEFAULT_DAILY_MENU_PRODUCT.description,
          categoryId: 'cat-menu-del-dia',
          price: cleanPrice,
          station: 'cocina_caliente',
          prepTimeMinutes: dailyMenuProduct.prepTimeMinutes || 12,
          recipe: dailyMenuProduct.recipe || [],
          isAvailable: params.isVisible,
          isAvailableForSale: params.isVisible,
          isVisibleInMenu: params.isVisible,
          isDailyMenu: true,
          status: params.isVisible ? 'activo' : 'inactivo',
          sku: dailyMenuProduct.sku || DEFAULT_DAILY_MENU_PRODUCT.sku,
          image: dailyMenuProduct.images?.[0] || DEFAULT_DAILY_MENU_PRODUCT.images?.[0] || '',
          branchId: 'all',
          prepStationId: 'st-cocina-caliente',
          variants: [],
        }),
        { merge: true }
      );

      // 3. Actualizar estado local inmediatamente para reactividad instantánea (primer producto)
      setProducts((prev) => {
        const withoutDaily = prev.filter((p) => p.id !== prodId && !p.isDailyMenu);
        const prevDaily = prev.find((p) => p.id === prodId || p.isDailyMenu);
        const merged: Product = {
          ...DEFAULT_DAILY_MENU_PRODUCT,
          ...(prevDaily || {}),
          ...updatedProductData,
        } as Product;
        return [merged, ...withoutDaily];
      });

      setMenuItems((prev) => {
        const withoutDaily = prev.filter((m) => m.id !== prodId && !m.isDailyMenu);
        const item: MenuItem = {
          id: prodId,
          name: cleanName,
          description: dailyMenuProduct.description || DEFAULT_DAILY_MENU_PRODUCT.description,
          categoryId: 'cat-menu-del-dia',
          price: cleanPrice,
          station: 'cocina_caliente',
          prepTimeMinutes: dailyMenuProduct.prepTimeMinutes || 12,
          recipe: dailyMenuProduct.recipe || [],
          isAvailable: params.isVisible,
          isAvailableForSale: params.isVisible,
          isVisibleInMenu: params.isVisible,
          isDailyMenu: true,
          status: params.isVisible ? 'activo' : 'inactivo',
          sku: dailyMenuProduct.sku || DEFAULT_DAILY_MENU_PRODUCT.sku,
          image: dailyMenuProduct.images?.[0] || DEFAULT_DAILY_MENU_PRODUCT.images?.[0] || '',
          branchId: 'all',
          prepStationId: 'st-cocina-caliente',
          variants: [],
        };
        return [item, ...withoutDaily];
      });

      await logAuditAction({
        entityType: 'product',
        entityId: prodId,
        entityName: cleanName,
        action: 'update',
        details: buildDailyMenuAuditSummary({
          name: cleanName,
          price: cleanPrice,
          isVisible: params.isVisible,
          featureGroups: params.featureGroups,
        }),
      });
    } catch (error) {
      console.error('Error saving daily menu config:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'products');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const createCategory = async (
    data: Omit<Category, 'id' | 'createdAt'>
  ): Promise<string> => {
    try {
      setActionLoading(true);
      const newRef = doc(collection(db, 'categories'));
      const id = newRef.id;
      const newCat: Category = {
        ...data,
        id,
        createdAt: new Date().toISOString(),
      };
      await setDoc(newRef, newCat);
      await setDoc(doc(db, 'menuCategories', id), {
        id,
        name: data.name,
        order: data.order,
        icon: data.icon || 'Utensils',
      }, { merge: true }).catch(() => {});
      setCatalogCategories((prev) => [...prev.filter((c) => c.id !== id), newCat]);
      setCategories((prev) => [
        ...prev.filter((c) => c.id !== id),
        { id, name: data.name, order: data.order, icon: data.icon || 'Utensils' },
      ]);
      await logAuditAction({
        entityType: 'category',
        entityId: id,
        entityName: data.name,
        action: 'create',
        details: `Categoría gastronómica creada: ${data.name}`,
      });
      return id;
    } catch (error) {
      console.error('Error creating category:', error);
      handleFirestoreError(error, OperationType.CREATE, 'categories');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const updateCategory = async (id: string, data: Partial<Category>): Promise<void> => {
    try {
      setActionLoading(true);
      await setDoc(doc(db, 'categories', id), data, { merge: true });
      if (data.name !== undefined || data.order !== undefined || data.icon !== undefined) {
        const menuCatUpdate: Record<string, any> = {};
        if (data.name !== undefined) menuCatUpdate.name = data.name;
        if (data.order !== undefined) menuCatUpdate.order = data.order;
        if (data.icon !== undefined) menuCatUpdate.icon = data.icon;
        await setDoc(doc(db, 'menuCategories', id), menuCatUpdate, { merge: true }).catch((err) => {
          console.warn(`[updateCategory] Note: menuCategories/${id} secondary sync skipped:`, err?.message || err);
        });
      }
      setCatalogCategories((prev) =>
        prev.map((c) => (c.id === id ? { ...c, ...data, updatedAt: new Date() } : c))
      );
      setCategories((prev) =>
        prev.map((c) => (c.id === id ? { ...c, ...data } : c))
      );
      const cat = catalogCategories.find((c) => c.id === id);
      await logAuditAction({
        entityType: 'category',
        entityId: id,
        entityName: data.name || cat?.name || id,
        action: 'update',
        details: `Categoría actualizada: [${Object.keys(data).join(', ')}]`,
      });
    } catch (error) {
      console.error('Error updating category:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'categories');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const toggleCategoryActive = async (id: string, isActive: boolean): Promise<void> => {
    try {
      await setDoc(doc(db, 'categories', id), { isActive }, { merge: true });
      setCatalogCategories((prev) =>
        prev.map((c) => (c.id === id ? { ...c, isActive } : c))
      );
      const cat = catalogCategories.find((c) => c.id === id);
      await logAuditAction({
        entityType: 'category',
        entityId: id,
        entityName: cat?.name || id,
        action: isActive ? 'activate' : 'deactivate',
        details: `Categoría ${isActive ? 'activada' : 'desactivada'} en el sistema`,
      });
    } catch (error) {
      console.error('Error toggling category active:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'categories');
      throw error;
    }
  };

  const toggleCategoryVisibility = async (id: string, isVisible: boolean): Promise<void> => {
    try {
      await setDoc(doc(db, 'categories', id), { isVisibleInMenu: isVisible }, { merge: true });
      setCatalogCategories((prev) =>
        prev.map((c) => (c.id === id ? { ...c, isVisibleInMenu: isVisible } : c))
      );
      const cat = catalogCategories.find((c) => c.id === id);
      await logAuditAction({
        entityType: 'category',
        entityId: id,
        entityName: cat?.name || id,
        action: 'update',
        details: `Visibilidad de categoría en menú cambiada a: ${isVisible ? 'VISIBLE' : 'OCULTA'}`,
      });
    } catch (error) {
      console.error('Error toggling category visibility:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'categories');
      throw error;
    }
  };

  const reorderCategories = async (orderedIds: string[]): Promise<void> => {
    try {
      for (let i = 0; i < orderedIds.length; i++) {
        const catId = orderedIds[i];
        await setDoc(doc(db, 'categories', catId), { order: i + 1 }, { merge: true });
        await setDoc(doc(db, 'menuCategories', catId), { order: i + 1 }, { merge: true }).catch(() => {});
      }
      setCatalogCategories((prev) => {
        const orderMap = new Map(orderedIds.map((id, index) => [id, index + 1]));
        return [...prev]
          .map((c) => (orderMap.has(c.id) ? { ...c, order: orderMap.get(c.id)! } : c))
          .sort((a, b) => a.order - b.order);
      });
      await logAuditAction({
        entityType: 'category',
        entityId: 'all',
        entityName: 'Categorías',
        action: 'update',
        details: `Reordenamiento visual de ${orderedIds.length} categorías`,
      });
    } catch (error) {
      console.error('Error reordering categories:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'categories');
      throw error;
    }
  };

  const reorderProducts = async (
    updates: Array<{ id: string; displayOrder?: number; globalOrder?: number }>
  ): Promise<void> => {
    try {
      const now = new Date().toISOString();
      const updateMap = new Map(updates.map((u) => [u.id, u]));

      // Actualizar estado local inmediatamente para respuesta instantánea en la UI
      setProducts((prev) =>
        prev.map((p) => {
          const upd = updateMap.get(p.id);
          if (!upd) return p;
          return {
            ...p,
            ...(upd.displayOrder !== undefined ? { displayOrder: upd.displayOrder } : {}),
            ...(upd.globalOrder !== undefined ? { globalOrder: upd.globalOrder } : {}),
            updatedAt: now,
          };
        })
      );

      setMenuItems((prev) =>
        prev.map((m) => {
          const upd = updateMap.get(m.id);
          if (!upd) return m;
          return {
            ...m,
            ...(upd.displayOrder !== undefined ? { displayOrder: upd.displayOrder } : {}),
            ...(upd.globalOrder !== undefined ? { globalOrder: upd.globalOrder } : {}),
          };
        })
      );

      for (const item of updates) {
        const payload: Record<string, any> = { updatedAt: now };
        if (item.displayOrder !== undefined) payload.displayOrder = item.displayOrder;
        if (item.globalOrder !== undefined) payload.globalOrder = item.globalOrder;

        await setDoc(doc(db, 'products', item.id), payload, { merge: true });
        await setDoc(doc(db, 'menuItems', item.id), payload, { merge: true }).catch(() => {});
      }

      await logAuditAction({
        entityType: 'product',
        entityId: 'all',
        entityName: 'Catálogo de Productos',
        action: 'update',
        details: `Reordenamiento de posiciones de ${updates.length} productos en el catálogo`,
      });
    } catch (error) {
      console.error('Error reordering products:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'products');
      throw error;
    }
  };

  const deleteCategory = async (id: string): Promise<void> => {
    try {
      if (id === 'cat-menu-del-dia' || id.includes('menu-del-dia')) {
        throw new Error('La categoría "Menú del Día" está protegida por el sistema y no puede ser eliminada.');
      }
      setActionLoading(true);
      const cat = catalogCategories.find((c) => c.id === id);
      const catName = cat?.name || id;

      // 1. Eliminar permanentemente de Firestore
      await deleteDoc(doc(db, 'categories', id)).catch(async (err) => {
        console.warn('deleteDoc categories falló, intentando soft-delete:', err);
        await setDoc(doc(db, 'categories', id), { isActive: false, isDeleted: true }, { merge: true });
      });
      await deleteDoc(doc(db, 'menuCategories', id)).catch(() => {});

      // 2. Actualizar estado local reactivo inmediatamente
      setCatalogCategories((prev) => prev.filter((c) => c.id !== id));
      setCategories((prev) => prev.filter((c) => c.id !== id));

      await logAuditAction({
        entityType: 'category',
        entityId: id,
        entityName: catName,
        action: 'delete',
        details: `Categoría gastronómica "${catName}" eliminada permanentemente del sistema`,
      });
    } catch (error) {
      console.error('Error deleting category:', error);
      handleFirestoreError(error, OperationType.DELETE, 'categories');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const createModifierGroup = async (
    data: Omit<ModifierGroup, 'id'>
  ): Promise<string> => {
    try {
      setActionLoading(true);
      const newRef = doc(collection(db, 'modifierGroups'));
      const id = newRef.id;
      const newGroup: ModifierGroup = { ...data, id };
      await setDoc(newRef, sanitizeFirestoreData(newGroup));

      // Actualizar estado local inmediatamente
      setModifierGroups((prev) => [...prev.filter((g) => g.id !== id), newGroup]);

      await logAuditAction({
        entityType: 'modifier_group',
        entityId: id,
        entityName: data.name,
        action: 'create',
        details: `Grupo de modificadores creado: ${data.name} (${data.options.length} opciones)`,
      });
      return id;
    } catch (error) {
      console.error('Error creating modifier group:', error);
      handleFirestoreError(error, OperationType.CREATE, 'modifierGroups');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const updateModifierGroup = async (
    id: string,
    data: Partial<ModifierGroup>
  ): Promise<void> => {
    try {
      setActionLoading(true);
      await setDoc(doc(db, 'modifierGroups', id), sanitizeFirestoreData(data), { merge: true });

      // Actualizar estado local inmediatamente
      setModifierGroups((prev) => prev.map((g) => (g.id === id ? { ...g, ...data } : g)));

      const grp = modifierGroups.find((g) => g.id === id);
      await logAuditAction({
        entityType: 'modifier_group',
        entityId: id,
        entityName: data.name || grp?.name || id,
        action: 'update',
        details: `Grupo de modificadores actualizado: [${Object.keys(data).join(', ')}]`,
      });
    } catch (error) {
      console.error('Error updating modifier group:', error);
      handleFirestoreError(error, OperationType.UPDATE, 'modifierGroups');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const deleteModifierGroup = async (id: string): Promise<void> => {
    try {
      setActionLoading(true);
      const grp = modifierGroups.find((g) => g.id === id);
      const grpName = grp?.name || id;

      // 1. Eliminar permanentemente de Firestore
      try {
        await deleteDoc(doc(db, 'modifierGroups', id));
      } catch (delErr) {
        console.warn('deleteDoc modifierGroups falló, intentando soft-delete:', delErr);
        await setDoc(doc(db, 'modifierGroups', id), { isActive: false }, { merge: true }).catch(() => {});
      }

      // 2. Actualizar estado local inmediatamente para reactividad instantánea
      setModifierGroups((prev) => prev.filter((g) => g.id !== id));

      // 3. Desvincular de productos que tengan este modificador asignado
      setProducts((prev) =>
        prev.map((p) => {
          if (p.modifierGroupIds && p.modifierGroupIds.includes(id)) {
            const updatedIds = p.modifierGroupIds.filter((gid) => gid !== id);
            setDoc(doc(db, 'products', p.id), { modifierGroupIds: updatedIds }, { merge: true }).catch(() => {});
            return { ...p, modifierGroupIds: updatedIds };
          }
          return p;
        })
      );

      await logAuditAction({
        entityType: 'modifier_group',
        entityId: id,
        entityName: grpName,
        action: 'delete',
        details: `Grupo de modificadores eliminado: ${grpName}`,
      });
    } catch (error) {
      console.error('Error deleting modifier group:', error);
      handleFirestoreError(error, OperationType.DELETE, 'modifierGroups');
      throw error;
    } finally {
      setActionLoading(false);
    }
  };

  const createSupplier = async (data: Omit<Supplier, 'id' | 'createdAt'>): Promise<string> => {
    try {
      setActionLoading(true);
      const ref = doc(collection(db, 'suppliers'));
      const id = ref.id;
      const newSup: Supplier = {
        ...data,
        id,
        createdAt: new Date().toISOString(),
      };
      await setDoc(ref, newSup);
      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: data.name,
        action: 'create',
        details: `Proveedor creado: ${data.name} (NIT/CC: ${data.document})`,
      });
      return id;
    } catch (err) {
      console.error('Error creating supplier:', err);
      handleFirestoreError(err, OperationType.CREATE, 'suppliers');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const updateSupplier = async (id: string, data: Partial<Supplier>): Promise<void> => {
    try {
      setActionLoading(true);
      await updateDoc(doc(db, 'suppliers', id), data);
      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: data.name || id,
        action: 'update',
        details: `Proveedor actualizado: [${Object.keys(data).join(', ')}]`,
      });
    } catch (err) {
      console.error('Error updating supplier:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'suppliers');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const toggleSupplierStatus = async (id: string, status: 'activo' | 'inactivo'): Promise<void> => {
    try {
      await updateDoc(doc(db, 'suppliers', id), { status });
    } catch (err) {
      console.error('Error toggling supplier status:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'suppliers');
      throw err;
    }
  };

  const createPurchase = async (params: {
    supplierId: string;
    supplierName: string;
    date: string;
    documentNumber: string;
    items: Array<{
      ingredientId: string;
      ingredientName: string;
      quantity: number;
      unit: InventoryUnit;
      unitCost: number;
    }>;
    paymentMethod: PaymentMethod | 'credito';
    amountPaid: number;
    observations?: string;
  }): Promise<string> => {
    try {
      setActionLoading(true);
      const subtotal = params.items.reduce((sum, i) => sum + i.quantity * i.unitCost, 0);
      const tax = Math.round(subtotal * 0.19);
      const total = subtotal + tax;
      const amountPaid = Math.min(total, Math.max(0, params.amountPaid));
      const balanceDue = total - amountPaid;
      const paymentStatus = determinePurchasePaymentStatus(total, amountPaid);

      const purchaseRef = doc(collection(db, 'purchases'));
      const purchaseId = purchaseRef.id;

      const purchaseItems: PurchaseItem[] = params.items.map((i) => ({
        ...i,
        total: i.quantity * i.unitCost,
      }));

      const newPurchase: Purchase = {
        id: purchaseId,
        branchId: currentBranchId,
        supplierId: params.supplierId,
        supplierName: params.supplierName,
        date: params.date,
        documentNumber: params.documentNumber,
        items: purchaseItems,
        subtotal,
        tax,
        total,
        paymentMethod: params.paymentMethod,
        paymentStatus,
        amountPaid,
        balanceDue,
        observations: params.observations,
        status: 'confirmada',
        userId: staffName,
        userName: staffName,
        createdAt: new Date().toISOString(),
      };

      await setDoc(purchaseRef, newPurchase);

      for (const pItem of purchaseItems) {
        const invItem = inventory.find((i) => i.id === pItem.ingredientId);
        const currentStock = invItem ? invItem.currentStock : 0;
        const currentCost = invItem ? invItem.costPerUnit || 0 : 0;
        const newStock = currentStock + pItem.quantity;
        const newCost = calculateNewAverageCost(currentStock, currentCost, pItem.quantity, pItem.unitCost);

        if (invItem) {
          await updateDoc(doc(db, 'inventoryItems', invItem.id), {
            currentStock: newStock,
            costPerUnit: newCost,
            updatedAt: new Date().toISOString(),
          });
        }

        const movRef = doc(collection(db, 'inventoryMovements'));
        const newMov: InventoryMovement = {
          id: movRef.id,
          branchId: currentBranchId,
          itemId: pItem.ingredientId,
          itemName: pItem.ingredientName,
          type: 'compra_entrada',
          quantity: pItem.quantity,
          previousStock: currentStock,
          newStock,
          reason: `Compra #${params.documentNumber} (${params.supplierName})`,
          userId: staffName,
          userName: staffName,
          createdAt: new Date().toISOString(),
        };
        await setDoc(movRef, newMov);
      }

      if (amountPaid > 0) {
        const payRef = doc(collection(db, 'purchasePayments'));
        const newPay: PurchasePayment = {
          id: payRef.id,
          branchId: currentBranchId,
          purchaseId,
          supplierId: params.supplierId,
          supplierName: params.supplierName,
          amount: amountPaid,
          paymentMethod: params.paymentMethod === 'credito' ? 'efectivo' : params.paymentMethod,
          date: new Date().toISOString(),
          userId: staffName,
          userName: staffName,
        };
        await setDoc(payRef, newPay);
      }

      await logAuditAction({
        entityType: 'branch',
        entityId: purchaseId,
        entityName: `Compra ${params.documentNumber}`,
        action: 'create',
        details: `Compra registrada a proveedor ${params.supplierName} por ${formatCOP(total)}`,
      });

      return purchaseId;
    } catch (err) {
      console.error('Error creating purchase:', err);
      handleFirestoreError(err, OperationType.CREATE, 'purchases');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const createExpense = async (data: {
    category: string;
    concept: string;
    thirdParty: string;
    paymentMethod: string;
    amount: number;
    observations: string;
  }): Promise<Expense> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const ref = doc(collection(db, 'expenses'));
      const id = ref.id;
      const consecutivo = `EXP-${Math.floor(1000 + Math.random() * 9000)}`;

      const newExpense: Expense = {
        id,
        branchId: currentBranchId,
        category: data.category,
        concept: data.concept,
        thirdParty: data.thirdParty,
        paymentMethod: data.paymentMethod,
        amount: data.amount,
        observations: data.observations,
        createdAt: now,
        userId: staffName,
        userName: staffName,
        status: 'activo',
        consecutivo,
      };

      await setDoc(ref, sanitizeFirestoreData(newExpense));

      if (activeShift && data.paymentMethod === 'efectivo') {
        await addCashMovement(
          'egreso',
          data.amount,
          `Gasto #${consecutivo} (${data.concept}) - ${data.thirdParty}`
        );
      }

      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: `Gasto #${consecutivo}`,
        action: 'create',
        details: `Gasto registrado: ${data.concept} por $${data.amount.toLocaleString('es-CO')} (${data.category})`,
      });

      return newExpense;
    } catch (err) {
      console.error('Error creating expense:', err);
      handleFirestoreError(err, OperationType.CREATE, 'expenses');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const createSupplierAdvance = async (params: {
    supplierId: string;
    supplierName: string;
    amount: number;
    paymentMethod: PaymentMethod;
    observations?: string;
  }): Promise<string> => {
    try {
      setActionLoading(true);
      const validation = validateFinancialAmount(params.amount);
      if (!validation.isValid) throw new Error(validation.error);

      const branch = branches.find((b) => b.id === currentBranchId);
      const branchSnapshot: BranchReceiptSnapshot = {
        id: currentBranchId,
        branchId: currentBranchId,
        name: branch?.name || 'Sede Principal',
        nit: branch?.nit || '',
        address: branch?.address || '',
        phone: branch?.phone || '',
        printConfig: branch?.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
      };

      const receiptNumber = `ANT-${1000 + supplierAdvances.length + 1}`;
      const ref = doc(collection(db, 'supplierAdvances'));
      const id = ref.id;

      const adv: SupplierAdvance = {
        id,
        receiptNumber,
        branchId: currentBranchId,
        supplierId: params.supplierId,
        supplierName: params.supplierName,
        amount: params.amount,
        originalAmount: params.amount,
        appliedAmount: 0,
        reintegratedAmount: 0,
        availableBalance: params.amount,
        balance: params.amount,
        date: new Date().toISOString().split('T')[0],
        paymentMethod: params.paymentMethod,
        observations: params.observations,
        status: 'disponible',
        userId: staffName,
        userName: staffName,
        createdAt: new Date().toISOString(),
        branchSnapshot,
      };

      await setDoc(ref, adv);

      if (params.paymentMethod === 'efectivo') {
        await addCashMovement('egreso', params.amount, `Anticipo a proveedor ${params.supplierName} (${receiptNumber})`);
      }

      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: `Anticipo ${receiptNumber}`,
        action: 'create',
        details: `Anticipo a proveedor ${params.supplierName} registrado por ${formatCOP(params.amount)} (${params.paymentMethod})`,
      });

      return id;
    } catch (err) {
      console.error('Error creating supplier advance:', err);
      handleFirestoreError(err, OperationType.CREATE, 'supplierAdvances');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const registerSupplierAdvanceReintegro = async (params: {
    advanceId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    observations?: string;
  }): Promise<string> => {
    try {
      setActionLoading(true);
      const adv = supplierAdvances.find((a) => a.id === params.advanceId);
      if (!adv) throw new Error('Anticipo no encontrado');

      const currentAvailable = adv.availableBalance !== undefined ? adv.availableBalance : adv.balance;
      const validation = validateFinancialAmount(params.amount, currentAvailable);
      if (!validation.isValid) throw new Error(validation.error);

      const newReintegrated = (adv.reintegratedAmount || 0) + params.amount;
      const newAvailable = calculateAdvanceAvailableBalance(
        adv.originalAmount || adv.amount,
        adv.appliedAmount || 0,
        newReintegrated,
        adv.status || 'disponible'
      );
      const newStatus = determineAdvanceStatus(
        adv.originalAmount || adv.amount,
        adv.appliedAmount || 0,
        newReintegrated,
        adv.status === 'anulado'
      );

      await updateDoc(doc(db, 'supplierAdvances', adv.id), {
        reintegratedAmount: newReintegrated,
        availableBalance: newAvailable,
        balance: newAvailable,
        status: newStatus,
      });

      const branch = branches.find((b) => b.id === currentBranchId);
      const branchSnapshot: BranchReceiptSnapshot = {
        id: currentBranchId,
        branchId: currentBranchId,
        name: branch?.name || 'Sede Principal',
        nit: branch?.nit || '',
        address: branch?.address || '',
        phone: branch?.phone || '',
        printConfig: branch?.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
      };

      const receiptNumber = `REI-${1000 + supplierAdvanceReintegros.length + 1}`;
      const reiRef = doc(collection(db, 'supplierAdvanceReintegros'));
      const reintegroObj: SupplierAdvanceReintegro = {
        id: reiRef.id,
        receiptNumber,
        branchId: currentBranchId,
        advanceId: adv.id,
        supplierId: adv.supplierId,
        supplierName: adv.supplierName,
        amount: params.amount,
        paymentMethod: params.paymentMethod,
        date: new Date().toISOString(),
        observations: params.observations,
        userId: staffName,
        userName: staffName,
        createdAt: new Date().toISOString(),
        branchSnapshot,
      };

      await setDoc(reiRef, reintegroObj);

      if (params.paymentMethod === 'efectivo') {
        await addCashMovement('ingreso', params.amount, `Reintegro de anticipo ${adv.receiptNumber || adv.id} - ${adv.supplierName}`);
      }

      await logAuditAction({
        entityType: 'branch',
        entityId: adv.id,
        entityName: `Reintegro ${receiptNumber}`,
        action: 'update',
        details: `Reintegro de ${formatCOP(params.amount)} recibido de proveedor ${adv.supplierName}`,
      });

      return reiRef.id;
    } catch (err) {
      console.error('Error registering supplier advance reintegro:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'supplierAdvances');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const voidSupplierAdvance = async (advanceId: string, reason: string): Promise<void> => {
    try {
      setActionLoading(true);
      const adv = supplierAdvances.find((a) => a.id === advanceId);
      if (!adv) throw new Error('Anticipo no encontrado');

      const voidedAdv = voidSupplierAdvanceRecord(adv, reason, staffName);

      await updateDoc(doc(db, 'supplierAdvances', adv.id), {
        status: voidedAdv.status,
        availableBalance: 0,
        balance: 0,
        voidReason: voidedAdv.voidReason,
        voidedBy: voidedAdv.voidedBy,
        voidedAt: voidedAdv.voidedAt,
      });

      if (adv.paymentMethod === 'efectivo') {
        await addCashMovement('ingreso', adv.amount, `Anulación de anticipo ${adv.receiptNumber || adv.id} - ${adv.supplierName}`);
      }

      await logAuditAction({
        entityType: 'branch',
        entityId: adv.id,
        entityName: `Anulación Anticipo ${adv.receiptNumber || adv.id}`,
        action: 'update',
        details: `Anticipo anulado. Motivo: ${reason}`,
      });
    } catch (err) {
      console.error('Error voiding supplier advance:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'supplierAdvances');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const addPurchasePayment = async (params: {
    purchaseId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    advanceId?: string;
    notes?: string;
  }): Promise<void> => {
    try {
      setActionLoading(true);
      const purchase = purchases.find((p) => p.id === params.purchaseId);
      if (!purchase) throw new Error('Compra no encontrada');

      const validation = validateFinancialAmount(params.amount, purchase.balanceDue);
      if (!validation.isValid) throw new Error(validation.error);

      const amountToPay = Math.min(purchase.balanceDue, params.amount);
      const isAdvanceApp = !!params.advanceId;

      if (isAdvanceApp) {
        const adv = supplierAdvances.find((a) => a.id === params.advanceId);
        if (!adv) throw new Error('Anticipo no encontrado');
        const advAvailable = adv.availableBalance !== undefined ? adv.availableBalance : adv.balance;
        if (advAvailable < amountToPay) {
          throw new Error(`El saldo disponible del anticipo ($ ${formatCOP(advAvailable)}) es inferior al monto a aplicar.`);
        }

        const newApplied = (adv.appliedAmount || 0) + amountToPay;
        const newAvailable = calculateAdvanceAvailableBalance(
          adv.originalAmount || adv.amount,
          newApplied,
          adv.reintegratedAmount || 0,
          adv.status || 'disponible'
        );
        const newStatus = determineAdvanceStatus(
          adv.originalAmount || adv.amount,
          newApplied,
          adv.reintegratedAmount || 0,
          adv.status === 'anulado'
        );

        await updateDoc(doc(db, 'supplierAdvances', adv.id), {
          appliedAmount: newApplied,
          availableBalance: newAvailable,
          balance: newAvailable,
          status: newStatus,
        });
      } else if (params.paymentMethod === 'efectivo') {
        await addCashMovement('egreso', amountToPay, `Pago a proveedor ${purchase.supplierName} / Factura #${purchase.documentNumber}`);
      }

      const branch = branches.find((b) => b.id === currentBranchId);
      const branchSnapshot: BranchReceiptSnapshot = {
        id: currentBranchId,
        branchId: currentBranchId,
        name: branch?.name || 'Sede Principal',
        nit: branch?.nit || '',
        address: branch?.address || '',
        phone: branch?.phone || '',
        printConfig: branch?.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
      };

      const receiptNumber = `PAG-${1000 + purchasePayments.length + 1}`;
      const payRef = doc(collection(db, 'purchasePayments'));
      const newPay: PurchasePayment = {
        id: payRef.id,
        receiptNumber,
        branchId: currentBranchId,
        purchaseId: purchase.id,
        supplierId: purchase.supplierId,
        supplierName: purchase.supplierName,
        amount: amountToPay,
        paymentMethod: params.paymentMethod,
        type: isAdvanceApp ? 'aplicacion_anticipo' : 'pago_real',
        advanceId: params.advanceId,
        status: 'activo',
        notes: params.notes,
        date: new Date().toISOString(),
        userId: staffName,
        userName: staffName,
        createdAt: new Date().toISOString(),
        branchSnapshot,
      };

      await setDoc(payRef, newPay);

      const purchasePaymentsForThis = [...purchasePayments, newPay].filter((p) => p.purchaseId === purchase.id);
      const recalculated = recalculatePurchasePayableBalance(purchase.total, purchasePaymentsForThis);

      await updateDoc(doc(db, 'purchases', purchase.id), {
        amountPaid: recalculated.totalCovered,
        balanceDue: recalculated.balanceDue,
        paymentStatus: recalculated.paymentStatus,
      });

      await logAuditAction({
        entityType: 'branch',
        entityId: purchase.id,
        entityName: `Abono Compra ${purchase.documentNumber}`,
        action: 'update',
        details: `${isAdvanceApp ? 'Aplicación de anticipo' : 'Pago'} por ${formatCOP(amountToPay)} a factura #${purchase.documentNumber}`,
      });
    } catch (err) {
      console.error('Error adding purchase payment:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'purchases');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const editPurchasePayment = async (
    paymentId: string,
    updates: { amount: number; paymentMethod: PaymentMethod; notes?: string }
  ): Promise<void> => {
    try {
      setActionLoading(true);
      const payment = purchasePayments.find((p) => p.id === paymentId);
      if (!payment || payment.status === 'anulado') throw new Error('Comprobante de pago no válido');

      const purchase = purchases.find((p) => p.id === payment.purchaseId);
      if (!purchase) throw new Error('Compra de origen no encontrada');

      await updateDoc(doc(db, 'purchasePayments', payment.id), {
        amount: updates.amount,
        paymentMethod: updates.paymentMethod,
        notes: updates.notes,
        updatedAt: new Date().toISOString(),
      });

      const updatedPaymentsList = purchasePayments
        .map((p) => (p.id === payment.id ? { ...p, amount: updates.amount, paymentMethod: updates.paymentMethod } : p))
        .filter((p) => p.purchaseId === purchase.id);

      const recalculated = recalculatePurchasePayableBalance(purchase.total, updatedPaymentsList);

      await updateDoc(doc(db, 'purchases', purchase.id), {
        amountPaid: recalculated.totalCovered,
        balanceDue: recalculated.balanceDue,
        paymentStatus: recalculated.paymentStatus,
      });

      await logAuditAction({
        entityType: 'branch',
        entityId: payment.id,
        entityName: `Edición Comprobante ${payment.receiptNumber || payment.id}`,
        action: 'update',
        details: `Comprobante de pago modificado a ${formatCOP(updates.amount)} (${updates.paymentMethod})`,
      });
    } catch (err) {
      console.error('Error editing purchase payment:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'purchasePayments');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const voidPurchasePayment = async (paymentId: string, reason: string): Promise<void> => {
    try {
      setActionLoading(true);
      const payment = purchasePayments.find((p) => p.id === paymentId);
      if (!payment || payment.status === 'anulado') throw new Error('Comprobante de pago no encontrado o ya anulado');

      const purchase = purchases.find((p) => p.id === payment.purchaseId);
      if (!purchase) throw new Error('Compra de origen no encontrada');

      const voidedPay = voidPurchasePaymentRecord(payment, reason, staffName);

      await updateDoc(doc(db, 'purchasePayments', payment.id), {
        status: voidedPay.status,
        voidReason: voidedPay.voidReason,
        voidedBy: voidedPay.voidedBy,
        voidedAt: voidedPay.voidedAt,
        updatedAt: voidedPay.updatedAt,
      });

      if (payment.type === 'aplicacion_anticipo' && payment.advanceId) {
        const adv = supplierAdvances.find((a) => a.id === payment.advanceId);
        if (adv) {
          const newApplied = Math.max(0, (adv.appliedAmount || 0) - payment.amount);
          const newAvailable = calculateAdvanceAvailableBalance(
            adv.originalAmount || adv.amount,
            newApplied,
            adv.reintegratedAmount || 0,
            adv.status || 'disponible'
          );
          const newStatus = determineAdvanceStatus(
            adv.originalAmount || adv.amount,
            newApplied,
            adv.reintegratedAmount || 0,
            adv.status === 'anulado'
          );

          await updateDoc(doc(db, 'supplierAdvances', adv.id), {
            appliedAmount: newApplied,
            availableBalance: newAvailable,
            balance: newAvailable,
            status: newStatus,
          });
        }
      } else if (payment.paymentMethod === 'efectivo') {
        await addCashMovement('ingreso', payment.amount, `Anulación de pago a proveedor ${payment.supplierName} / Factura #${purchase.documentNumber}`);
      }

      const updatedPaymentsList = purchasePayments.map((p) => (p.id === payment.id ? { ...p, status: 'anulado' as const } : p)).filter((p) => p.purchaseId === purchase.id);
      const recalculated = recalculatePurchasePayableBalance(purchase.total, updatedPaymentsList);

      await updateDoc(doc(db, 'purchases', purchase.id), {
        amountPaid: recalculated.totalCovered,
        balanceDue: recalculated.balanceDue,
        paymentStatus: recalculated.paymentStatus,
      });

      await logAuditAction({
        entityType: 'branch',
        entityId: payment.id,
        entityName: `Anulación Pago ${payment.receiptNumber || payment.id}`,
        action: 'update',
        details: `Comprobante de pago anulado. Motivo: ${reason}`,
      });
    } catch (err) {
      console.error('Error voiding purchase payment:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'purchasePayments');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const cancelPurchase = async (purchaseId: string): Promise<void> => {
    try {
      setActionLoading(true);
      const purchase = purchases.find((p) => p.id === purchaseId);
      if (!purchase || purchase.status === 'anulada') throw new Error('Compra inválida');

      const validation = validatePurchaseCancellation(purchase.items, inventory);
      if (!validation.canCancel) {
        throw new Error(validation.error || 'No se puede anular la compra');
      }

      for (const pItem of purchase.items) {
        const invItem = inventory.find((i) => i.id === pItem.ingredientId);
        if (invItem) {
          const newStock = invItem.currentStock - pItem.quantity;
          await updateDoc(doc(db, 'inventoryItems', invItem.id), {
            currentStock: newStock,
            updatedAt: new Date().toISOString(),
          });

          const movRef = doc(collection(db, 'inventoryMovements'));
          const newMov: InventoryMovement = {
            id: movRef.id,
            branchId: currentBranchId,
            itemId: pItem.ingredientId,
            itemName: pItem.ingredientName,
            type: 'ajuste_manual',
            quantity: -pItem.quantity,
            previousStock: invItem.currentStock,
            newStock,
            reason: `Anulación Compra #${purchase.documentNumber}`,
            userId: staffName,
            userName: staffName,
            createdAt: new Date().toISOString(),
          };
          await setDoc(movRef, newMov);
        }
      }

      await updateDoc(doc(db, 'purchases', purchase.id), {
        status: 'anulada',
        balanceDue: 0,
      });

      await logAuditAction({
        entityType: 'branch',
        entityId: purchase.id,
        entityName: `Anulación Compra ${purchase.documentNumber}`,
        action: 'update',
        details: `Compra ${purchase.documentNumber} anulada y stock revertido`,
      });
    } catch (err) {
      console.error('Error canceling purchase:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'purchases');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const createCustomer = async (
    data: Omit<Customer, 'id' | 'createdAt' | 'loyaltyPoints' | 'totalSpent' | 'visitsCount' | 'status'>
  ): Promise<string> => {
    try {
      setActionLoading(true);
      const ref = doc(collection(db, 'customers'));
      const id = ref.id;
      const initialPoints = 50;

      const newCustomer: Customer = {
        ...data,
        id,
        branchId: 'all',
        status: 'activo',
        loyaltyPoints: initialPoints,
        totalSpent: 0,
        visitsCount: 0,
        createdAt: new Date().toISOString(),
      };

      await setDoc(ref, newCustomer);

      const txRef = doc(collection(db, 'loyaltyTransactions'));
      const initialTx: LoyaltyTransaction = {
        id: txRef.id,
        branchId: currentBranchId,
        customerId: id,
        customerName: data.name,
        type: 'acumulacion',
        points: initialPoints,
        reason: 'Bono de bienvenida por registro en Sistema Colmena',
        userId: staffName,
        userName: staffName,
        createdAt: new Date().toISOString(),
      };
      await setDoc(txRef, initialTx);

      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: data.name,
        action: 'create',
        details: `Cliente registrado: ${data.name} (${data.documentNumber})`,
      });

      return id;
    } catch (err) {
      console.error('Error creating customer:', err);
      handleFirestoreError(err, OperationType.CREATE, 'customers');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const updateCustomer = async (id: string, data: Partial<Customer>): Promise<void> => {
    try {
      setActionLoading(true);
      await updateDoc(doc(db, 'customers', id), data);
      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: data.name || id,
        action: 'update',
        details: `Cliente actualizado: [${Object.keys(data).join(', ')}]`,
      });
    } catch (err) {
      console.error('Error updating customer:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'customers');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const toggleCustomerStatus = async (id: string, status: CustomerStatus): Promise<void> => {
    try {
      await updateDoc(doc(db, 'customers', id), { status });
    } catch (err) {
      console.error('Error toggling customer status:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'customers');
      throw err;
    }
  };

  const adjustCustomerPoints = async (customerId: string, points: number, reason: string): Promise<void> => {
    try {
      setActionLoading(true);
      const cust = customers.find((c) => c.id === customerId);
      if (!cust) throw new Error('Cliente no encontrado');

      const newPoints = Math.max(0, cust.loyaltyPoints + points);
      await updateDoc(doc(db, 'customers', customerId), {
        loyaltyPoints: newPoints,
      });

      const txRef = doc(collection(db, 'loyaltyTransactions'));
      const tx: LoyaltyTransaction = {
        id: txRef.id,
        branchId: currentBranchId,
        customerId,
        customerName: cust.name,
        type: points >= 0 ? 'acumulacion' : 'redencion',
        points: Math.abs(points),
        reason,
        userId: staffName,
        userName: staffName,
        createdAt: new Date().toISOString(),
      };
      await setDoc(txRef, tx);
    } catch (err) {
      console.error('Error adjusting customer points:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'customers');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  // ==========================================
  // OPERACIONES DE SEPARADOS, CARTERA Y ABONOS
  // ==========================================

  const createSeparado = async (data: {
    customerId: string;
    customerName: string;
    customerPhone: string;
    customerDocument: string;
    customerAddress?: string;
    items: SeparadoItem[];
    initialDeposit: number;
    deliveryDate: string;
    deliveryTime?: string;
    reserveInventory?: boolean;
    notes?: string;
    paymentMethod?: PaymentMethod;
  }): Promise<{ separadoId: string; receiptAbono?: Abono }> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const ref = doc(collection(db, 'separados'));
      const id = ref.id;
      const code = `SEP-${Math.floor(1000 + Math.random() * 9000)}`;

      const totalAmount = data.items.reduce((sum, item) => sum + (item.totalPrice || item.quantity * item.unitPrice), 0);
      const initialDeposit = Math.max(0, data.initialDeposit || 0);
      const pendingBalance = Math.max(0, totalAmount - initialDeposit);

      const originBranch = branches.find((b) => b.id === currentBranchId) || branches[0];
      const branchSnapshot: BranchReceiptSnapshot = {
        branchId: originBranch?.id || currentBranchId,
        name: originBranch?.name || 'SISTEMA COLMENA RESTAURANTE',
        nit: originBranch?.nit || '901.458.920-4',
        address: originBranch?.address || '',
        phone: originBranch?.phone || '',
        logoUrl: originBranch?.logoUrl || '',
        notes: originBranch?.notes || '',
        printConfig: originBranch?.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
        resolutionDian: originBranch?.receiptConfig?.resolutionDian || '',
        prefix: originBranch?.receiptConfig?.prefix || 'SEP-',
        issuedAt: now,
      };

      let initialAbono: Abono | undefined;

      // Si hay anticipo inicial, registrar Abono y movimiento en caja
      if (initialDeposit > 0) {
        const abonoRef = doc(collection(db, 'abonos'));
        initialAbono = {
          id: abonoRef.id,
          parentId: id,
          parentType: 'separado',
          receiptNumber: `ABN-${Math.floor(1000 + Math.random() * 9000)}`,
          branchId: currentBranchId,
          branchSnapshot,
          customerId: data.customerId,
          customerName: data.customerName,
          customerDocument: data.customerDocument,
          customerPhone: data.customerPhone,
          amount: initialDeposit,
          paymentMethod: data.paymentMethod || 'efectivo',
          notes: 'Anticipo inicial por reserva de separado',
          shiftId: activeShift ? activeShift.id : undefined,
          userId: staffName,
          userName: staffName,
          createdAt: now,
          status: 'activo',
        };
        await setDoc(abonoRef, sanitizeFirestoreData(initialAbono));

        if (activeShift && (data.paymentMethod === 'efectivo' || !data.paymentMethod)) {
          await addCashMovement(
            'ingreso',
            initialDeposit,
            `Anticipo Separado #${code} - ${data.customerName}`
          );
        }
      }

      const newSeparado: Separado = {
        id,
        code,
        branchId: currentBranchId,
        branchSnapshot,
        customerId: data.customerId,
        customerName: data.customerName,
        customerPhone: data.customerPhone,
        customerDocument: data.customerDocument,
        customerAddress: data.customerAddress || '',
        items: data.items,
        totalAmount,
        initialDeposit,
        totalAbonado: initialDeposit,
        pendingBalance,
        deliveryDate: data.deliveryDate,
        deliveryTime: data.deliveryTime || '12:00',
        reserveInventory: Boolean(data.reserveInventory),
        inventoryReserved: Boolean(data.reserveInventory),
        sentToKitchen: false,
        status: 'activo',
        deliveryStatus: 'pendiente',
        notes: data.notes || '',
        createdAt: now,
        updatedAt: now,
        createdBy: staffName,
      };

      await setDoc(ref, sanitizeFirestoreData(newSeparado));

      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: `Separado #${code}`,
        action: 'create',
        details: `Separado registrado para ${data.customerName} - Total: $${totalAmount.toLocaleString('es-CO')} - Anticipo: $${initialDeposit.toLocaleString('es-CO')}`,
      });

      return { separadoId: id, receiptAbono: initialAbono };
    } catch (err) {
      console.error('Error creating separado:', err);
      handleFirestoreError(err, OperationType.CREATE, 'separados');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const registerSeparadoAbono = async (params: {
    separadoId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    notes?: string;
  }): Promise<Abono> => {
    setActionLoading(true);
    try {
      const sep = separados.find((s) => s.id === params.separadoId);
      if (!sep) throw new Error('Separado no encontrado');

      const validation = validateAbonoAmount(params.amount, sep.pendingBalance);
      if (!validation.isValid) {
        throw new Error(validation.error || 'Monto de abono inválido');
      }

      const now = new Date().toISOString();
      const originBranch = branches.find((b) => b.id === sep.branchId) || branches[0];
      const branchSnapshot: BranchReceiptSnapshot = {
        branchId: originBranch?.id || sep.branchId,
        name: originBranch?.name || 'SISTEMA COLMENA RESTAURANTE',
        nit: originBranch?.nit || '901.458.920-4',
        address: originBranch?.address || '',
        phone: originBranch?.phone || '',
        logoUrl: originBranch?.logoUrl || '',
        notes: originBranch?.notes || '',
        printConfig: originBranch?.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
        resolutionDian: originBranch?.receiptConfig?.resolutionDian || '',
        prefix: originBranch?.receiptConfig?.prefix || 'ABN-',
        issuedAt: now,
      };

      const abonoRef = doc(collection(db, 'abonos'));
      const abonoId = abonoRef.id;
      const receiptNumber = `ABN-${Math.floor(1000 + Math.random() * 9000)}`;

      const newAbono: Abono = {
        id: abonoId,
        parentId: sep.id,
        parentType: 'separado',
        receiptNumber,
        branchId: sep.branchId,
        branchSnapshot,
        customerId: sep.customerId,
        customerName: sep.customerName,
        customerDocument: sep.customerDocument,
        customerPhone: sep.customerPhone,
        amount: params.amount,
        paymentMethod: params.paymentMethod,
        notes: params.notes || 'Abono a separado comercial',
        shiftId: activeShift ? activeShift.id : undefined,
        userId: staffName,
        userName: staffName,
        createdAt: now,
        status: 'activo',
      };

      await setDoc(abonoRef, sanitizeFirestoreData(newAbono));

      if (activeShift && params.paymentMethod === 'efectivo') {
        await addCashMovement(
          'ingreso',
          params.amount,
          `Abono a Separado #${sep.code} (${sep.customerName})`
        );
      }

      const existingAbonos = abonos.filter((a) => a.parentId === sep.id);
      const { totalAbonado, pendingBalance } = recalculateSeparadoBalance(
        sep.totalAmount,
        sep.initialDeposit,
        [...existingAbonos, newAbono]
      );

      await updateDoc(doc(db, 'separados', sep.id), {
        totalAbonado,
        pendingBalance,
        updatedAt: now,
      });

      await logAuditAction({
        entityType: 'branch',
        entityId: abonoId,
        entityName: `Abono #${receiptNumber}`,
        action: 'create',
        details: `Abono de $${params.amount.toLocaleString('es-CO')} registrado al Separado #${sep.code}`,
      });

      return newAbono;
    } catch (err) {
      console.error('Error registering separado abono:', err);
      handleFirestoreError(err, OperationType.CREATE, 'abonos');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const sendSeparadoToKitchen = async (separadoId: string): Promise<void> => {
    setActionLoading(true);
    try {
      const sep = separados.find((s) => s.id === separadoId);
      if (!sep) throw new Error('Separado no encontrado');

      const now = new Date().toISOString();
      const comandaRef = doc(collection(db, 'comandas'));
      const comandaId = comandaRef.id;

      const comandaItems = sep.items.map((it, idx) => ({
        orderItemId: `sep-item-${idx}-${Date.now()}`,
        menuItemId: it.menuItemId || `menu-${idx}`,
        name: it.name,
        quantity: it.quantity,
        station: 'cocina_caliente' as KitchenStation,
        notes: it.notes || `Separado #${sep.code} - Entrega: ${sep.deliveryDate} ${sep.deliveryTime || ''}`,
        status: 'pendiente' as const,
      }));

      const newComanda: Comanda = {
        id: comandaId,
        branchId: sep.branchId,
        orderId: sep.id,
        orderNumber: parseInt(sep.code.replace(/\D/g, '')) || 9999,
        tableName: `Separado #${sep.code} (${sep.customerName})`,
        orderType: 'para_llevar',
        roundNumber: 1,
        status: 'nueva',
        items: comandaItems,
        waiterName: staffName,
        createdAt: now,
        updatedAt: now,
      };

      await setDoc(comandaRef, sanitizeFirestoreData(newComanda));

      await updateDoc(doc(db, 'separados', sep.id), {
        sentToKitchen: true,
        deliveryStatus: 'en_cocina',
        kitchenComandaId: comandaId,
        updatedAt: now,
      });

      await logAuditAction({
        entityType: 'pedidos',
        entityId: sep.id,
        entityName: `Comanda Separado #${sep.code}`,
        action: 'create',
        details: `Separado #${sep.code} enviado a cocina para preparación`,
      });
    } catch (err) {
      console.error('Error sending separado to kitchen:', err);
      handleFirestoreError(err, OperationType.CREATE, 'comandas');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const finalizeSeparado = async (separadoId: string): Promise<void> => {
    setActionLoading(true);
    try {
      const sep = separados.find((s) => s.id === separadoId);
      if (!sep) throw new Error('Separado no encontrado');
      if (sep.pendingBalance > 0) {
        throw new Error(`El separado tiene un saldo pendiente de $${sep.pendingBalance.toLocaleString('es-CO')}. Debe completar los abonos antes de finalizar.`);
      }

      const now = new Date().toISOString();

      for (const item of sep.items) {
        if (item.recipe && item.recipe.length > 0) {
          for (const ing of item.recipe) {
            const invItem = inventory.find((i) => i.id === ing.inventoryItemId);
            if (invItem) {
              const qtyDeducted = ing.quantity * item.quantity;
              const newStock = Math.max(0, invItem.currentStock - qtyDeducted);
              await updateDoc(doc(db, 'inventoryItems', invItem.id), {
                currentStock: newStock,
                updatedAt: now,
              });

              const movRef = doc(collection(db, 'inventoryMovements'));
              const newMov: InventoryMovement = {
                id: movRef.id,
                branchId: sep.branchId,
                itemId: invItem.id,
                itemName: invItem.name,
                type: 'consumo_comanda',
                quantity: -qtyDeducted,
                previousStock: invItem.currentStock,
                newStock,
                reason: `Entrega Separado #${sep.code} (${item.name} x${item.quantity})`,
                userId: staffName,
                userName: staffName,
                createdAt: now,
              };
              await setDoc(movRef, newMov);
            }
          }
        }
      }

      await updateDoc(doc(db, 'separados', sep.id), {
        status: 'completado',
        deliveryStatus: 'entregado',
        updatedAt: now,
      });

      await logAuditAction({
        entityType: 'branch',
        entityId: sep.id,
        entityName: `Separado #${sep.code}`,
        action: 'update',
        details: `Separado finalizado y entregado al cliente ${sep.customerName}`,
      });
    } catch (err) {
      console.error('Error finalizing separado:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'separados');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const cancelSeparado = async (separadoId: string, reason: string, refundAmount?: number): Promise<void> => {
    setActionLoading(true);
    try {
      const sep = separados.find((s) => s.id === separadoId);
      if (!sep) throw new Error('Separado no encontrado');
      if (!reason || reason.trim().length < 5) {
        throw new Error('Debe proporcionar un motivo de cancelación detallado (mínimo 5 caracteres).');
      }

      const now = new Date().toISOString();
      const refund = Math.max(0, refundAmount || 0);

      if (refund > 0 && activeShift) {
        await addCashMovement(
          'egreso',
          refund,
          `Devolución cancelación Separado #${sep.code}: ${reason.trim()}`
        );
      }

      await updateDoc(doc(db, 'separados', sep.id), {
        status: 'cancelado',
        cancellationReason: reason.trim(),
        cancelledAt: now,
        cancelledBy: staffName,
        refundAmount: refund,
        updatedAt: now,
      });

      await logAuditAction({
        entityType: 'branch',
        entityId: sep.id,
        entityName: `Separado #${sep.code}`,
        action: 'status_change',
        details: `Separado cancelado. Motivo: ${reason.trim()}. Devolución: $${refund.toLocaleString('es-CO')}`,
      });
    } catch (err) {
      console.error('Error canceling separado:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'separados');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const createCarteraRecord = async (data: {
    saleId: string;
    orderNumber: number;
    customerId: string;
    customerName: string;
    customerPhone: string;
    customerDocument: string;
    customerAddress?: string;
    totalAmount: number;
    initialPayment: number;
    dueDate: string;
    notes?: string;
    paymentMethod?: PaymentMethod;
  }): Promise<{ carteraId: string; receiptAbono?: Abono }> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const ref = doc(collection(db, 'cartera'));
      const id = ref.id;
      const code = `CRD-${data.orderNumber || Math.floor(1000 + Math.random() * 9000)}`;

      const totalAmount = data.totalAmount;
      const initialPayment = Math.max(0, data.initialPayment || 0);
      const balanceDue = Math.max(0, totalAmount - initialPayment);

      const originBranch = branches.find((b) => b.id === currentBranchId) || branches[0];
      const branchSnapshot: BranchReceiptSnapshot = {
        branchId: originBranch?.id || currentBranchId,
        name: originBranch?.name || 'SISTEMA COLMENA RESTAURANTE',
        nit: originBranch?.nit || '901.458.920-4',
        address: originBranch?.address || '',
        phone: originBranch?.phone || '',
        logoUrl: originBranch?.logoUrl || '',
        notes: originBranch?.notes || '',
        printConfig: originBranch?.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
        resolutionDian: originBranch?.receiptConfig?.resolutionDian || '',
        prefix: originBranch?.receiptConfig?.prefix || 'CRD-',
        issuedAt: now,
      };

      let initialAbono: Abono | undefined;

      if (initialPayment > 0) {
        const abonoRef = doc(collection(db, 'abonos'));
        initialAbono = {
          id: abonoRef.id,
          parentId: id,
          parentType: 'cartera',
          receiptNumber: `ABN-${Math.floor(1000 + Math.random() * 9000)}`,
          branchId: currentBranchId,
          branchSnapshot,
          customerId: data.customerId,
          customerName: data.customerName,
          customerDocument: data.customerDocument,
          customerPhone: data.customerPhone,
          amount: initialPayment,
          paymentMethod: data.paymentMethod || 'efectivo',
          notes: 'Pago inicial / Cuota inicial por venta a crédito',
          shiftId: activeShift ? activeShift.id : undefined,
          userId: staffName,
          userName: staffName,
          createdAt: now,
          status: 'activo',
        };
        await setDoc(abonoRef, sanitizeFirestoreData(initialAbono));

        if (activeShift && (data.paymentMethod === 'efectivo' || !data.paymentMethod)) {
          await addCashMovement(
            'ingreso',
            initialPayment,
            `Cuota inicial Cartera #${code} - ${data.customerName}`
          );
        }
      }

      const status: CarteraStatus = balanceDue <= 0 ? 'pagada' : isCarteraOverdue(data.dueDate) ? 'vencida' : 'vigente';

      const newCartera: CarteraRecord = {
        id,
        code,
        saleId: data.saleId,
        orderNumber: data.orderNumber,
        branchId: currentBranchId,
        branchSnapshot,
        customerId: data.customerId,
        customerName: data.customerName,
        customerPhone: data.customerPhone,
        customerDocument: data.customerDocument,
        customerAddress: data.customerAddress || '',
        totalAmount,
        initialPayment,
        totalAbonado: initialPayment,
        balanceDue,
        dueDate: data.dueDate,
        status,
        notes: data.notes || '',
        createdAt: now,
        updatedAt: now,
        createdBy: staffName,
      };

      await setDoc(ref, sanitizeFirestoreData(newCartera));

      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: `Cartera #${code}`,
        action: 'create',
        details: `Cuenta por cobrar registrada para ${data.customerName} - Saldo: $${balanceDue.toLocaleString('es-CO')}`,
      });

      return { carteraId: id, receiptAbono: initialAbono };
    } catch (err) {
      console.error('Error creating cartera record:', err);
      handleFirestoreError(err, OperationType.CREATE, 'cartera');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const sendOrderToCartera = async (params: {
    orderId: string;
    customerId?: string;
    customerName: string;
    customerPhone: string;
    customerDocument: string;
    customerAddress?: string;
    dueDate: string;
    notes?: string;
    updatedItems?: OrderItem[];
    tipAmount?: number;
  }): Promise<CarteraRecord> => {
    setActionLoading(true);
    try {
      const order = orders.find((o) => o.id === params.orderId);
      if (!order) throw new Error('Pedido no encontrado');

      const now = new Date().toISOString();
      const currentItems: OrderItem[] = params.updatedItems || order.items || [];
      const unpaidItems = currentItems.filter((it) => !it.paid && !it.cancelled);
      const taxRate = getEffectiveTaxRate(currentBranch);

      const unpaidSubtotal = unpaidItems.reduce((acc, it) => acc + it.price * it.quantity, 0);
      const unpaidTax = Math.round(unpaidSubtotal * taxRate);
      const tip = params.tipAmount !== undefined ? params.tipAmount : (order.tip || 0);
      const unpaidGrossTotal = unpaidSubtotal + unpaidTax + tip;

      const availableAdvance = Math.max(0, order.advanceAmount || 0);
      const advanceApplied = Math.min(unpaidGrossTotal, availableAdvance);
      const balanceDue = Math.max(0, unpaidGrossTotal - advanceApplied);

      if (balanceDue <= 0) {
        throw new Error('Este pedido no tiene saldo pendiente por enviar a cartera.');
      }

      const cleanName = params.customerName.trim() || order.customerName || 'Cliente Cartera';
      const cleanDoc = params.customerDocument.trim() || order.customerDocument || '222222222222';
      const cleanPhone = params.customerPhone.trim() || order.customerPhone || '';
      const cleanAddress = (params.customerAddress ?? order.customerAddress ?? '').trim();

      // Buscar o vincular cliente registrado
      const matchedCustomer = customers.find(
        (c) =>
          (params.customerId && c.id === params.customerId) ||
          (order.customerId && c.id === order.customerId) ||
          (cleanDoc && cleanDoc !== '222222222222' && c.documentNumber === cleanDoc) ||
          c.name.toLowerCase() === cleanName.toLowerCase()
      );
      const resolvedCustomerId = matchedCustomer?.id || params.customerId || order.customerId || `cust-${Date.now()}`;

      const ref = doc(collection(db, 'cartera'));
      const id = ref.id;
      const code = `CRD-${order.orderNumber || Math.floor(1000 + Math.random() * 9000)}`;

      const originBranch = branches.find((b) => b.id === (order.branchId || currentBranchId)) || branches[0];
      const branchSnapshot: BranchReceiptSnapshot = {
        branchId: originBranch?.id || currentBranchId,
        name: originBranch?.name || 'SISTEMA COLMENA RESTAURANTE',
        nit: originBranch?.nit || '901.458.920-4',
        address: originBranch?.address || '',
        phone: originBranch?.phone || '',
        logoUrl: originBranch?.logoUrl || '',
        notes: originBranch?.notes || '',
        printConfig: originBranch?.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
        resolutionDian: originBranch?.receiptConfig?.resolutionDian || '',
        prefix: originBranch?.receiptConfig?.prefix || 'CRD-',
        issuedAt: now,
      };

      const status: CarteraStatus = isCarteraOverdue(params.dueDate) ? 'vencida' : 'vigente';
      const baseTimeMs = Date.now();
      const carteraItems: CarteraProductItem[] = unpaidItems.map((it, idx) => ({
        id: it.id || `ci-${baseTimeMs}-${idx}`,
        menuItemId: it.menuItemId,
        name: it.name,
        price: it.price,
        quantity: it.quantity,
        station: it.station,
        notes: it.notes || '',
        selectedModifiers: it.selectedModifiers || [],
        adjustments: it.adjustments || [],
        effectiveRecipe: it.effectiveRecipe || [],
        addedAt: new Date(baseTimeMs + idx).toISOString(),
        addedBy: order.waiterName || staffName,
        paidChecked: false,
        sentToKitchen: Boolean(it.sentToKitchen),
      }));

      const newCartera: CarteraRecord = {
        id,
        code,
        saleId: order.id,
        orderNumber: order.orderNumber,
        branchId: order.branchId || currentBranchId,
        branchSnapshot,
        customerId: resolvedCustomerId,
        customerName: cleanName,
        customerPhone: cleanPhone,
        customerDocument: cleanDoc,
        customerAddress: cleanAddress,
        items: carteraItems,
        totalAmount: unpaidGrossTotal,
        initialPayment: advanceApplied,
        totalAbonado: advanceApplied,
        balanceDue,
        dueDate: params.dueDate,
        status,
        notes:
          params.notes?.trim() ||
          (order.fromSeparadoCode
            ? `Saldo pendiente de Pedido #${order.orderNumber} (Separado #${order.fromSeparadoCode})`
            : `Saldo pendiente enviado desde Pedido #${order.orderNumber}`),
        createdAt: now,
        updatedAt: now,
        createdBy: staffName,
      };

      await setDoc(ref, sanitizeFirestoreData(newCartera));

      // Sacar el pedido de los pedidos activos (pasa a 'facturado')
      const totalOrderSubtotal = currentItems
        .filter((it) => !it.cancelled)
        .reduce((acc, it) => acc + it.price * it.quantity, 0);
      const totalOrderTax = Math.round(totalOrderSubtotal * taxRate);
      const totalOrderAmount = totalOrderSubtotal + totalOrderTax + tip;

      await updateDoc(
        doc(db, 'orders', order.id),
        sanitizeFirestoreData({
          status: 'facturado',
          items: currentItems,
          subtotal: totalOrderSubtotal,
          tax: totalOrderTax,
          tip,
          total: totalOrderAmount,
          customerId: resolvedCustomerId,
          customerName: cleanName,
          customerDocument: cleanDoc,
          customerPhone: cleanPhone,
          customerAddress: cleanAddress,
          notes: `${order.notes ? `${order.notes} | ` : ''}Enviado a Cartera #${code} (Saldo: ${formatCOP(balanceDue)})`,
          updatedAt: now,
          branchSnapshot,
        })
      );

      // Si el pedido estaba en una mesa, liberarla inmediatamente
      if (order.tableId) {
        await updateDoc(doc(db, 'tables', order.tableId), {
          status: 'libre',
          currentOrderId: null,
          assignedWaiterName: null,
          openedAt: null,
          currentBillAmount: 0,
          hasOpenTab: false,
          updatedAt: now,
        }).catch(() => {});
      }

      await logAuditAction({
        entityType: 'pedidos',
        entityId: order.id,
        entityName: `Pedido #${order.orderNumber} → Cartera #${code}`,
        action: 'status_change',
        details: `Pedido #${order.orderNumber} cerrado y enviado a Cartera #${code} para ${cleanName} por saldo pendiente de ${formatCOP(balanceDue)}`,
      });

      return newCartera;
    } catch (err) {
      console.error('Error sending order to cartera:', err);
      handleFirestoreError(err, OperationType.CREATE, 'cartera');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const registerCarteraAbono = async (params: {
    carteraId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    notes?: string;
  }): Promise<Abono> => {
    setActionLoading(true);
    try {
      const crd = cartera.find((c) => c.id === params.carteraId);
      if (!crd) throw new Error('Cuenta de cartera no encontrada');

      const validation = validateAbonoAmount(params.amount, crd.balanceDue);
      if (!validation.isValid) {
        throw new Error(validation.error || 'Monto de abono inválido');
      }

      const now = new Date().toISOString();
      const originBranch = branches.find((b) => b.id === crd.branchId) || branches[0];
      const branchSnapshot: BranchReceiptSnapshot = {
        branchId: originBranch?.id || crd.branchId,
        name: originBranch?.name || 'SISTEMA COLMENA RESTAURANTE',
        nit: originBranch?.nit || '901.458.920-4',
        address: originBranch?.address || '',
        phone: originBranch?.phone || '',
        logoUrl: originBranch?.logoUrl || '',
        notes: originBranch?.notes || '',
        printConfig: originBranch?.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
        resolutionDian: originBranch?.receiptConfig?.resolutionDian || '',
        prefix: originBranch?.receiptConfig?.prefix || 'ABN-',
        issuedAt: now,
      };

      const abonoRef = doc(collection(db, 'abonos'));
      const abonoId = abonoRef.id;
      const receiptNumber = `ABN-${Math.floor(1000 + Math.random() * 9000)}`;

      const newAbono: Abono = {
        id: abonoId,
        parentId: crd.id,
        parentType: 'cartera',
        receiptNumber,
        branchId: crd.branchId,
        branchSnapshot,
        customerId: crd.customerId,
        customerName: crd.customerName,
        customerDocument: crd.customerDocument,
        customerPhone: crd.customerPhone,
        amount: params.amount,
        paymentMethod: params.paymentMethod,
        notes: params.notes || 'Abono a cartera de clientes',
        shiftId: activeShift ? activeShift.id : undefined,
        userId: staffName,
        userName: staffName,
        createdAt: now,
        status: 'activo',
      };

      await setDoc(abonoRef, sanitizeFirestoreData(newAbono));

      if (activeShift && params.paymentMethod === 'efectivo') {
        await addCashMovement(
          'ingreso',
          params.amount,
          `Abono Cartera #${crd.code} (${crd.customerName})`
        );
      }

      const existingAbonos = abonos.filter((a) => a.parentId === crd.id);
      const { totalAbonado, balanceDue, isFullyPaid } = recalculateCarteraBalance(
        crd.totalAmount,
        crd.initialPayment,
        [...existingAbonos, newAbono]
      );

      const status: CarteraStatus = isFullyPaid ? 'pagada' : isCarteraOverdue(crd.dueDate) ? 'vencida' : 'vigente';

      await updateDoc(doc(db, 'cartera', crd.id), {
        totalAbonado,
        balanceDue,
        status,
        updatedAt: now,
      });

      // Si la cuenta de cartera quedó saldada en su totalidad, retirar comandas activas asociadas de cocina
      if (isFullyPaid) {
        const orderComandas = comandas.filter(
          (c) =>
            (c.orderId === crd.saleId || c.orderId === crd.id) &&
            c.status !== 'servida' &&
            c.status !== 'cancelada'
        );
        for (const com of orderComandas) {
          await updateDoc(doc(db, 'comandas', com.id), {
            status: 'servida',
            items: com.items.map((it) => ({ ...it, status: 'servido' as ComandaItemStatus })),
            updatedAt: now,
          });
        }
      }

      await logAuditAction({
        entityType: 'branch',
        entityId: abonoId,
        entityName: `Abono #${receiptNumber}`,
        action: 'create',
        details: `Abono de $${params.amount.toLocaleString('es-CO')} registrado a Cartera #${crd.code}`,
      });

      return newAbono;
    } catch (err) {
      console.error('Error registering cartera abono:', err);
      handleFirestoreError(err, OperationType.CREATE, 'abonos');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const editAbono = async (abonoId: string, updates: { notes?: string; paymentMethod?: PaymentMethod }): Promise<void> => {
    setActionLoading(true);
    try {
      const ab = abonos.find((a) => a.id === abonoId);
      if (!ab) throw new Error('Abono no encontrado');
      if (ab.status === 'anulado') throw new Error('No se puede editar un abono anulado');

      const now = new Date().toISOString();
      await updateDoc(doc(db, 'abonos', abonoId), {
        ...updates,
        updatedAt: now,
      });

      await logAuditAction({
        entityType: 'branch',
        entityId: abonoId,
        entityName: `Abono #${ab.receiptNumber}`,
        action: 'update',
        details: `Edición de abono #${ab.receiptNumber}: ${Object.keys(updates).join(', ')}`,
      });
    } catch (err) {
      console.error('Error editing abono:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'abonos');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const voidAbono = async (abonoId: string, reason: string): Promise<void> => {
    setActionLoading(true);
    try {
      const ab = abonos.find((a) => a.id === abonoId);
      if (!ab) throw new Error('Abono no encontrado');

      const voided = voidAbonoRecord(ab, reason, staffName);
      const now = new Date().toISOString();

      await updateDoc(doc(db, 'abonos', abonoId), {
        status: 'anulado',
        voidReason: voided.voidReason,
        voidedAt: voided.voidedAt,
        voidedBy: voided.voidedBy,
        updatedAt: now,
      });

      // Si fue en efectivo y hay turno activo, registrar movimiento de egreso para cuadre de caja
      if (activeShift && ab.paymentMethod === 'efectivo') {
        await addCashMovement(
          'egreso',
          ab.amount,
          `Anulación de Abono #${ab.receiptNumber} (${ab.customerName}): ${reason}`
        );
      }

      // Reajustar saldo del padre sin anular la venta o separado
      if (ab.parentType === 'cartera') {
        const crd = cartera.find((c) => c.id === ab.parentId);
        if (crd) {
          const remainingAbonos = abonos.map((a) => (a.id === abonoId ? voided : a)).filter((a) => a.parentId === crd.id);
          const { totalAbonado, balanceDue, isFullyPaid } = recalculateCarteraBalance(
            crd.totalAmount,
            crd.initialPayment,
            remainingAbonos
          );
          const status: CarteraStatus = isFullyPaid ? 'pagada' : isCarteraOverdue(crd.dueDate) ? 'vencida' : 'vigente';
          await updateDoc(doc(db, 'cartera', crd.id), {
            totalAbonado,
            balanceDue,
            status,
            updatedAt: now,
          });
        }
      } else if (ab.parentType === 'separado') {
        const sep = separados.find((s) => s.id === ab.parentId);
        if (sep) {
          const remainingAbonos = abonos.map((a) => (a.id === abonoId ? voided : a)).filter((a) => a.parentId === sep.id);
          const { totalAbonado, pendingBalance } = recalculateSeparadoBalance(
            sep.totalAmount,
            sep.initialDeposit,
            remainingAbonos
          );
          await updateDoc(doc(db, 'separados', sep.id), {
            totalAbonado,
            pendingBalance,
            updatedAt: now,
          });
        }
      }

      await logAuditAction({
        entityType: 'branch',
        entityId: abonoId,
        entityName: `Anulación Abono #${ab.receiptNumber}`,
        action: 'status_change',
        details: `Abono de $${ab.amount.toLocaleString('es-CO')} anulado. Motivo: ${reason}`,
      });
    } catch (err) {
      console.error('Error voiding abono:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'abonos');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const cancelCarteraRecord = async (carteraId: string, reason: string): Promise<void> => {
    setActionLoading(true);
    try {
      const crd = cartera.find((c) => c.id === carteraId);
      if (!crd) throw new Error('Cuenta de cartera no encontrada');

      const cleanReason = reason.trim() || 'Anulada por solicitud del usuario';
      const now = new Date().toISOString();

      // Anular abonos activos asociados a esta cuenta de cartera
      const activeAbonosForCartera = abonos.filter(
        (a) => a.parentId === carteraId && a.parentType === 'cartera' && a.status === 'activo'
      );

      for (const ab of activeAbonosForCartera) {
        const voided = voidAbonoRecord(ab, `Anulación de Cartera #${crd.code}: ${cleanReason}`, staffName);
        await updateDoc(doc(db, 'abonos', ab.id), {
          status: 'anulado',
          voidReason: voided.voidReason,
          voidedAt: voided.voidedAt,
          voidedBy: voided.voidedBy,
          updatedAt: now,
        }).catch(() => {});

        if (activeShift && ab.paymentMethod === 'efectivo') {
          await addCashMovement(
            'egreso',
            ab.amount,
            `Reverso por anulación de Cartera #${crd.code} (Abono #${ab.receiptNumber}): ${cleanReason}`
          ).catch(() => {});
        }
      }

      const updatedFields: Partial<CarteraRecord> = {
        status: 'anulada',
        balanceDue: 0,
        cancellationReason: cleanReason,
        cancelledAt: now,
        cancelledBy: staffName,
        notes: `${crd.notes ? `${crd.notes} | ` : ''}[ANULADA: ${cleanReason}]`,
        updatedAt: now,
      };

      await updateDoc(doc(db, 'cartera', carteraId), sanitizeFirestoreData(updatedFields));

      setCartera((prev) =>
        prev.map((item) => (item.id === carteraId ? { ...item, ...updatedFields } : item))
      );

      if (activeAbonosForCartera.length > 0) {
        const voidedIds = new Set(activeAbonosForCartera.map((a) => a.id));
        setAbonos((prev) =>
          prev.map((a) =>
            voidedIds.has(a.id)
              ? {
                  ...a,
                  status: 'anulado',
                  voidReason: `Anulación de Cartera #${crd.code}: ${cleanReason}`,
                  voidedAt: now,
                  voidedBy: staffName,
                }
              : a
          )
        );
      }

      await logAuditAction({
        entityType: 'branch',
        entityId: carteraId,
        entityName: `Cartera #${crd.code}`,
        action: 'status_change',
        details: `Cuenta de cartera #${crd.code} (${crd.customerName}) ANULADA. Motivo: ${cleanReason}`,
      });
    } catch (err) {
      console.error('Error cancelling cartera record:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'cartera');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const deleteCarteraRecord = async (carteraId: string): Promise<void> => {
    setActionLoading(true);
    try {
      const crd = cartera.find((c) => c.id === carteraId);
      const code = crd?.code || carteraId;
      const customerName = crd?.customerName || 'Cliente';

      // Eliminar abonos asociados a esta cuenta de cartera
      const relatedAbonos = abonos.filter(
        (a) => a.parentId === carteraId && a.parentType === 'cartera'
      );
      for (const ab of relatedAbonos) {
        await deleteDoc(doc(db, 'abonos', ab.id)).catch(async () => {
          await updateDoc(doc(db, 'abonos', ab.id), {
            status: 'anulado',
            voidReason: `Cuenta de cartera #${code} eliminada`,
            updatedAt: new Date().toISOString(),
          }).catch(() => {});
        });
      }

      // Eliminar documento de cartera en Firestore
      try {
        await deleteDoc(doc(db, 'cartera', carteraId));
      } catch (delErr) {
        console.warn('Fallback soft-delete en cartera:', delErr);
        await setDoc(
          doc(db, 'cartera', carteraId),
          {
            status: 'anulada',
            balanceDue: 0,
            isDeleted: true,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      }

      setCartera((prev) => prev.filter((item) => item.id !== carteraId));
      if (relatedAbonos.length > 0) {
        const relatedIds = new Set(relatedAbonos.map((a) => a.id));
        setAbonos((prev) => prev.filter((a) => !relatedIds.has(a.id)));
      }

      await logAuditAction({
        entityType: 'branch',
        entityId: carteraId,
        entityName: `Cartera #${code}`,
        action: 'delete',
        details: `Cuenta de cartera #${code} de ${customerName} eliminada permanentemente del sistema`,
      });
    } catch (err) {
      console.error('Error deleting cartera record:', err);
      handleFirestoreError(err, OperationType.DELETE, 'cartera');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const toggleCarteraItemPaidChecked = async (
    carteraId: string,
    itemId: string,
    checked?: boolean
  ): Promise<void> => {
    try {
      const crd = cartera.find((c) => c.id === carteraId);
      if (!crd) throw new Error('Cuenta de cartera no encontrada');

      const now = new Date().toISOString();
      const baseItems = resolveCarteraProductItems(crd, orders);
      const updatedItems = toggleCarteraItemPaidVisual(
        baseItems,
        itemId,
        staffName,
        checked,
        now
      );

      await updateDoc(
        doc(db, 'cartera', carteraId),
        sanitizeFirestoreData({
          items: updatedItems,
          updatedAt: now,
        })
      );

      setCartera((prev) =>
        prev.map((item) =>
          item.id === carteraId
            ? { ...item, items: updatedItems, updatedAt: now }
            : item
        )
      );
    } catch (err) {
      console.error('Error toggling cartera item check:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'cartera');
      throw err;
    }
  };

  const addProductsToCarteraRecord = async (params: {
    carteraId: string;
    newItems: Array<{
      menuItem: MenuItem;
      quantity: number;
      notes?: string;
      selectedModifiers?: SelectedModifierDetail[];
      adjustments?: ProductAdjustment[];
      effectiveRecipe?: RecipeIngredient[];
    }>;
    sendToKitchen: boolean;
  }): Promise<{
    addedTotal: number;
    newTotalAmount: number;
    newBalanceDue: number;
    sentToKitchen: boolean;
  }> => {
    if (actionLoading) throw new Error('Operación en proceso');
    setActionLoading(true);
    try {
      const crd = cartera.find((c) => c.id === params.carteraId);
      if (!crd) throw new Error('Cuenta de cartera no encontrada');
      if (crd.status === 'anulada') {
        throw new Error('No se pueden agregar productos a una cuenta de cartera anulada');
      }
      if (!params.newItems || params.newItems.length === 0) {
        throw new Error('Seleccione al menos un producto para agregar');
      }

      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      const existingItems = resolveCarteraProductItems(crd, orders);

      const addedCarteraItems: CarteraProductItem[] = params.newItems.map((it, idx) => ({
        id: `ci-${crd.id}-${nowMs}-${idx + 1}`,
        menuItemId: it.menuItem.id,
        name: it.menuItem.name,
        price: it.menuItem.price,
        quantity: it.quantity,
        station: it.menuItem.station,
        notes: it.notes || '',
        selectedModifiers: it.selectedModifiers || [],
        adjustments: it.adjustments || [],
        effectiveRecipe: it.effectiveRecipe || it.menuItem.recipe || [],
        addedAt: new Date(nowMs + idx).toISOString(),
        addedBy: staffName,
        paidChecked: false,
        sentToKitchen: params.sendToKitchen,
      }));

      const updatedItems = [...existingItems, ...addedCarteraItems];

      const taxRate = getEffectiveTaxRate(currentBranch);
      const {
        addedTotal,
        newTotalAmount,
        newBalanceDue,
        nextStatus,
      } = calculateCarteraAdditionAmounts({
        newItems: params.newItems.map((it) => ({
          price: it.menuItem.price,
          quantity: it.quantity,
        })),
        taxRate,
        currentTotalAmount: crd.totalAmount,
        currentBalanceDue: crd.balanceDue,
        dueDate: crd.dueDate,
      });

      await updateDoc(
        doc(db, 'cartera', crd.id),
        sanitizeFirestoreData({
          items: updatedItems,
          totalAmount: newTotalAmount,
          balanceDue: newBalanceDue,
          status: nextStatus,
          updatedAt: now,
        })
      );

      setCartera((prev) =>
        prev.map((item) =>
          item.id === crd.id
            ? {
                ...item,
                items: updatedItems,
                totalAmount: newTotalAmount,
                balanceDue: newBalanceDue,
                status: nextStatus,
                updatedAt: now,
              }
            : item
        )
      );

      if (params.sendToKitchen) {
        const targetOrderId = crd.saleId || crd.id;
        const existingComandasForOrder = comandas.filter((c) => c.orderId === targetOrderId);
        const nextRoundNumber =
          existingComandasForOrder.reduce(
            (maxR, c) => Math.max(maxR, c.roundNumber || 1),
            0
          ) + 1;

        const comandaId = `com-${Date.now()}`;
        const comanda: Comanda = {
          id: comandaId,
          branchId: crd.branchId || currentBranchId,
          orderId: targetOrderId,
          orderNumber: crd.orderNumber || 0,
          tableName: `Cartera ${crd.code} · ${crd.customerName}`,
          orderType: 'mostrador',
          roundNumber: nextRoundNumber,
          status: 'nueva',
          items: addedCarteraItems.map((ci) => ({
            orderItemId: ci.id,
            menuItemId: ci.menuItemId,
            name: ci.name,
            quantity: ci.quantity,
            station: ci.station || 'cocina_caliente',
            notes: ci.notes,
            selectedModifiers: ci.selectedModifiers || [],
            status: 'pendiente',
          })),
          waiterName: staffName,
          createdAt: now,
          updatedAt: now,
        };
        await setDoc(doc(db, 'comandas', comandaId), sanitizeFirestoreData(comanda));

        const recipeDeductions = calculateRecipeDeductions(
          params.newItems.map((i) => ({
            recipe: i.effectiveRecipe || i.menuItem.recipe,
            quantity: i.quantity,
          }))
        );
        for (const [invId, deduction] of Object.entries(recipeDeductions)) {
          const invItem = inventory.find((it) => it.id === invId);
          if (invItem) {
            const previousStock = invItem.currentStock;
            const newStock = Math.max(0, previousStock - deduction.quantity);
            await updateDoc(doc(db, 'inventoryItems', invId), {
              currentStock: newStock,
              updatedAt: now,
            });

            const movId = `mov-${Date.now()}-${invId}`;
            const mov: InventoryMovement = {
              id: movId,
              branchId: crd.branchId || currentBranchId,
              itemId: invId,
              itemName: invItem.name,
              type: 'consumo_comanda',
              quantity: deduction.quantity,
              previousStock,
              newStock,
              reason: `Adición Cartera #${crd.code} (${crd.customerName})`,
              userId: userRole,
              userName: staffName,
              createdAt: now,
            };
            await setDoc(doc(db, 'inventoryMovements', movId), mov);
          }
        }
      }

      await logAuditAction({
        entityType: 'branch',
        entityId: crd.id,
        entityName: `Cartera #${crd.code}`,
        action: 'update',
        details: `Agregados ${params.newItems.reduce((s, i) => s + i.quantity, 0)} productos a Cartera #${crd.code} (${crd.customerName}) por ${formatCOP(addedTotal)}${params.sendToKitchen ? ' [Enviado a Cocina KDS]' : ''}. Nuevo saldo: ${formatCOP(newBalanceDue)}`,
      });

      return {
        addedTotal,
        newTotalAmount,
        newBalanceDue,
        sentToKitchen: params.sendToKitchen,
      };
    } catch (err) {
      console.error('Error adding products to cartera record:', err);
      handleFirestoreError(err, OperationType.UPDATE, 'cartera');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  // CRUD de Medios de Pago
  const createPaymentMethod = async (data: Omit<PaymentMethodItem, 'id' | 'createdAt'>): Promise<string> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const sanitized = sanitizeFirestoreData({
        ...data,
        createdAt: now,
        updatedAt: now,
      });
      const docRef = await addDoc(collection(db, 'payment_methods'), sanitized);
      await logAuditAction({
        entityType: 'branch',
        entityId: docRef.id,
        entityName: `Crear Medio de Pago: ${data.name}`,
        action: 'create',
        details: `Creado medio de pago ${data.name} (${data.category})`,
      });
      return docRef.id;
    } catch (err: any) {
      handleFirestoreError(err, OperationType.CREATE, 'payment_methods');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const updatePaymentMethod = async (id: string, updates: Partial<PaymentMethodItem>): Promise<void> => {
    setActionLoading(true);
    try {
      const docRef = doc(db, 'payment_methods', id);
      const sanitized = sanitizeFirestoreData({
        ...updates,
        updatedAt: new Date().toISOString(),
      });
      await updateDoc(docRef, sanitized);
      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: `Actualizar Medio de Pago: ${updates.name || id}`,
        action: 'update',
        details: `Actualizado medio de pago ${id}`,
      });
    } catch (err: any) {
      handleFirestoreError(err, OperationType.UPDATE, `payment_methods/${id}`);
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const deletePaymentMethod = async (id: string): Promise<void> => {
    setActionLoading(true);
    try {
      const target = paymentMethods.find((p) => p.id === id);
      const docRef = doc(db, 'payment_methods', id);
      await deleteDoc(docRef);
      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: `Eliminar Medio de Pago: ${target?.name || id}`,
        action: 'delete',
        details: `Eliminado medio de pago ${target?.name || id}`,
      });
    } catch (err: any) {
      handleFirestoreError(err, OperationType.DELETE, `payment_methods/${id}`);
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const togglePaymentMethodStatus = async (id: string, status?: boolean): Promise<void> => {
    const target = paymentMethods.find((p) => p.id === id);
    if (!target) return;
    const nextStatus = status !== undefined ? status : !target.isActive;
    await updatePaymentMethod(id, { isActive: nextStatus });
  };

  // CRUD de Otros Ingresos
  const createOtherIncome = async (data: {
    date?: string;
    concept: string;
    thirdParty?: string;
    paymentMethod: PaymentMethod;
    amount: number;
    observations?: string;
  }): Promise<OtherIncome> => {
    setActionLoading(true);
    try {
      const now = new Date().toISOString();
      const incomeDate = data.date || now;
      const consecutivo = `ING-${String(otherIncomes.length + 1).padStart(4, '0')}`;
      
      const newIncomeId = `inc-${Date.now()}`;
      let cashMovementId: string | undefined = undefined;

      // Si es en efectivo y hay turno activo, registrar ingreso en caja
      const isCash =
        data.paymentMethod === 'efectivo' ||
        (paymentMethods.find((p) => p.name.toLowerCase() === data.paymentMethod.toLowerCase())?.isCashType ?? false);
      if (isCash && activeShift) {
        await addCashMovement(
          'ingreso',
          data.amount,
          `Otro Ingreso #${consecutivo}: ${data.concept} (${data.thirdParty || 'General'})`
        );
      }

      const originBranch = branches.find((b) => b.id === currentBranchId) || branches[0];
      const branchSnapshot: BranchReceiptSnapshot = {
        branchId: originBranch?.id || currentBranchId,
        name: originBranch?.name || currentBranch?.name || 'SISTEMA COLMENA RESTAURANTE',
        nit: originBranch?.nit || currentBranch?.nit || '901.458.920-4',
        address: originBranch?.address || currentBranch?.address || '',
        phone: originBranch?.phone || currentBranch?.phone || '',
        logoUrl: originBranch?.logoUrl || '',
        notes: originBranch?.notes || '',
        printConfig: originBranch?.printConfig || DEFAULT_BRANCH_PRINT_CONFIG,
        resolutionDian: originBranch?.receiptConfig?.resolutionDian || '',
        prefix: originBranch?.receiptConfig?.prefix || 'ING-',
        issuedAt: now,
      };

      const newIncome: OtherIncome = {
        id: newIncomeId,
        consecutivo,
        branchId: currentBranchId,
        branchSnapshot,
        date: incomeDate,
        concept: data.concept,
        thirdParty: data.thirdParty || undefined,
        paymentMethod: data.paymentMethod,
        amount: data.amount,
        observations: data.observations || undefined,
        status: 'activo',
        userId: staffName,
        userName: staffName,
        shiftId: activeShift?.id,
        cashMovementId,
        createdAt: now,
        updatedAt: now,
      };

      const sanitized = sanitizeFirestoreData(newIncome);
      await setDoc(doc(db, 'other_incomes', newIncomeId), sanitized);

      await logAuditAction({
        entityType: 'branch',
        entityId: newIncomeId,
        entityName: `Otro Ingreso #${consecutivo}`,
        action: 'create',
        details: `Registrado ingreso de ${formatCOP(data.amount)} (${data.concept}) vía ${data.paymentMethod}`,
      });

      return newIncome;
    } catch (err: any) {
      handleFirestoreError(err, OperationType.CREATE, 'other_incomes');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const updateOtherIncome = async (id: string, updates: Partial<OtherIncome>): Promise<void> => {
    setActionLoading(true);
    try {
      const target = otherIncomes.find((i) => i.id === id);
      if (!target) throw new Error('Ingreso no encontrado');

      const now = new Date().toISOString();
      const docRef = doc(db, 'other_incomes', id);
      const sanitized = sanitizeFirestoreData({
        ...updates,
        updatedAt: now,
      });

      await updateDoc(docRef, sanitized);

      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: `Edición Ingreso #${target.consecutivo}`,
        action: 'update',
        details: `Actualizado ingreso #${target.consecutivo}. Monto: ${updates.amount ? formatCOP(updates.amount) : formatCOP(target.amount)}`,
      });
    } catch (err: any) {
      handleFirestoreError(err, OperationType.UPDATE, `other_incomes/${id}`);
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const voidOtherIncome = async (id: string, reason: string): Promise<void> => {
    setActionLoading(true);
    try {
      const target = otherIncomes.find((i) => i.id === id);
      if (!target) throw new Error('Ingreso no encontrado');
      if (target.status === 'anulado') throw new Error('Este ingreso ya fue anulado previamente');

      const now = new Date().toISOString();
      const docRef = doc(db, 'other_incomes', id);

      // Si fue en efectivo y hay turno activo, registrar egreso para reversión en caja
      const isCash =
        target.paymentMethod === 'efectivo' ||
        (paymentMethods.find((p) => p.name.toLowerCase() === target.paymentMethod.toLowerCase())?.isCashType ?? false);
      if (isCash && activeShift) {
        await addCashMovement(
          'egreso',
          target.amount,
          `Anulación Otro Ingreso #${target.consecutivo} (${target.concept}): ${reason}`
        );
      }

      await updateDoc(docRef, {
        status: 'anulado',
        voidReason: reason,
        voidedAt: now,
        voidedBy: staffName,
        updatedAt: now,
      });

      await logAuditAction({
        entityType: 'branch',
        entityId: id,
        entityName: `Anulación Ingreso #${target.consecutivo}`,
        action: 'status_change',
        details: `Ingreso #${target.consecutivo} de ${formatCOP(target.amount)} anulado. Motivo: ${reason}`,
      });
    } catch (err: any) {
      handleFirestoreError(err, OperationType.UPDATE, `other_incomes/${id}`);
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const voidPayment = async (paymentId: string, reason: string): Promise<void> => {
    setActionLoading(true);
    try {
      const target = payments.find((p) => p.id === paymentId);
      if (!target) throw new Error('Pago no encontrado');
      if (target.status === 'anulado') throw new Error('Este pago ya fue anulado');

      const now = new Date().toISOString();
      const docRef = doc(db, 'payments', paymentId);

      // Si fue en efectivo (o pago mixto con parte en efectivo) y hay turno activo, revertir en caja
      if (activeShift) {
        if (target.method.toLowerCase().includes('efectivo')) {
          await addCashMovement(
            'egreso',
            target.amountPaid,
            `Anulación Pago Venta #${target.orderNumber}: ${reason}`
          );
        } else if (target.method === 'mixto' && target.splits && target.splits.length > 0) {
          const cashPortion = target.splits
            .filter((s) => s.method.toLowerCase().includes('efectivo'))
            .reduce((sum, s) => sum + (s.amount || 0), 0);
          if (cashPortion > 0) {
            await addCashMovement(
              'egreso',
              cashPortion,
              `Anulación Pago Mixto (Parte Efectivo) Venta #${target.orderNumber}: ${reason}`
            );
          }
        }
      }

      await updateDoc(docRef, {
        status: 'anulado',
        voidReason: reason,
        voidedAt: now,
        voidedBy: staffName,
      });

      await logAuditAction({
        entityType: 'branch',
        entityId: paymentId,
        entityName: `Anulación Pago #${target.orderNumber}`,
        action: 'status_change',
        details: `Pago de venta #${target.orderNumber} por ${formatCOP(target.amountPaid)} anulado. Motivo: ${reason}`,
      });
    } catch (err: any) {
      handleFirestoreError(err, OperationType.UPDATE, `payments/${paymentId}`);
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  // Helper para convertir Product y MenuItem unificados para pedidos, POS y comandas
  const activeProductsAsMenuItems: MenuItem[] = React.useMemo(() => {
    const stationMap: Record<string, KitchenStation> = {
      'st-parrilla': 'parrilla',
      'st-bar-bebidas': 'bar_bebidas',
      'st-postres': 'postres',
      'st-cocina-fria': 'cocina_fria',
      'st-cocina-caliente': 'cocina_caliente',
    };

    // Mapear productos activos desde Módulo 03
    const mappedProducts: MenuItem[] = products
      .filter((p) => p.status === 'activo' && p.isAvailableForSale !== false)
      .map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description || '',
        categoryId: p.categoryId,
        price: p.price,
        station: stationMap[p.prepStationId] || 'cocina_caliente',
        prepTimeMinutes: p.prepTimeMinutes || 15,
        recipe: (p.recipe as any) || [],
        isAvailable: true,
        image: (p.images && p.images[0]) || '',
        sku: p.sku,
        images: p.images,
        branchId: p.branchId,
        prepStationId: p.prepStationId,
        isAvailableForSale: p.isAvailableForSale,
        isAvailableForDelivery: p.isAvailableForDelivery,
        isVisibleInMenu: p.isVisibleInMenu,
        status: p.status,
        variants: p.variants,
        modifierGroupIds: p.modifierGroupIds,
        isCombo: p.isCombo,
        isDailyMenu: p.isDailyMenu,
        featureGroups: p.featureGroups,
        comboConfig: p.comboConfig,
        displayOrder: p.displayOrder,
        globalOrder: p.globalOrder,
      }));

    // Combinar con menuItems evitando duplicados por id
    const existingIds = new Set(mappedProducts.map((m) => m.id));
    const extraMenuItems = menuItems.filter(
      (m) => !existingIds.has(m.id) && m.isAvailable !== false
    );
    const combined = [...mappedProducts, ...extraMenuItems];
    combined.sort((a, b) => {
      const orderA = a.displayOrder ?? a.globalOrder;
      const orderB = b.displayOrder ?? b.globalOrder;
      if (typeof orderA === 'number' && typeof orderB === 'number' && orderA !== orderB) {
        return orderA - orderB;
      }
      if (typeof orderA === 'number' && typeof orderB !== 'number') return -1;
      if (typeof orderA !== 'number' && typeof orderB === 'number') return 1;
      const aDaily = a.id === 'prod-almuerzo-del-dia' || Boolean(a.isDailyMenu);
      const bDaily = b.id === 'prod-almuerzo-del-dia' || Boolean(b.isDailyMenu);
      if (aDaily && !bDaily) return -1;
      if (!aDaily && bDaily) return 1;
      return (a.name || '').localeCompare(b.name || '', 'es');
    });
    return combined;
  }, [products, menuItems]);

  const activeCombinedCategories: MenuCategory[] = React.useMemo(() => {
    if (catalogCategories && catalogCategories.length > 0) {
      return catalogCategories
        .filter((c) => c.isActive !== false && c.isVisibleInMenu !== false)
        .map((c, idx) => ({
          id: c.id,
          name: c.name,
          order: c.order ?? idx + 1,
          icon: c.icon,
          isActive: c.isActive,
          isVisibleInMenu: c.isVisibleInMenu,
          description: c.description,
        }))
        .sort((a, b) => (a.order || 0) - (b.order || 0));
    }

    return [...categories].sort((a, b) => (a.order || 0) - (b.order || 0));
  }, [catalogCategories, categories]);

  // Helper para refrescar automáticamente solo los dominios bajo demanda afectados tras una escritura
  const withDomainRefresh = <T extends (...args: any[]) => Promise<any>>(
    fn: T,
    domains: readonly DataDomain[]
  ): T => {
    return (async (...args: Parameters<T>) => {
      const result = await fn(...args);
      void refreshLoadedDomains(domains);
      return result;
    }) as T;
  };

  return (
    <RestaurantContext.Provider
      value={{
        branches,
        currentBranch,
        setCurrentBranchId,
        userRole,
        setUserRole,
        staffName,
        setStaffName,
        isLoading,
        actionLoading,

        tables,
        areas,
        prepStations,
        auditLogs,
        orders,
        visibleOrders,
        activeOrders,
        payments,
        comandas,
        activeComandas,
        inventory,
        inventoryMovements,
        productionLogs,
        activeShift,
        cashMovements,
        cashClosures,
        categories: activeCombinedCategories,
        menuItems: activeProductsAsMenuItems,

        // Módulo 03
        products,
        catalogCategories,
        modifierGroups,
        dailyMenuProduct,
        saveDailyMenuConfig,
        createProduct: withDomainRefresh(createProduct, ['catalogConfig']),
        importProductsFromExcel: withDomainRefresh(importProductsFromExcel, ['catalogConfig']),
        updateProduct: withDomainRefresh(updateProduct, ['catalogConfig']),
        deleteProduct: withDomainRefresh(deleteProduct, ['catalogConfig']),
        toggleProductStatus: withDomainRefresh(toggleProductStatus, ['catalogConfig']),
        createCategory: withDomainRefresh(createCategory, ['catalogConfig']),
        updateCategory: withDomainRefresh(updateCategory, ['catalogConfig']),
        toggleCategoryActive: withDomainRefresh(toggleCategoryActive, ['catalogConfig']),
        toggleCategoryVisibility: withDomainRefresh(toggleCategoryVisibility, ['catalogConfig']),
        reorderCategories: withDomainRefresh(reorderCategories, ['catalogConfig']),
        reorderProducts: withDomainRefresh(reorderProducts, ['catalogConfig']),
        deleteCategory: withDomainRefresh(deleteCategory, ['catalogConfig']),
        createModifierGroup,
        updateModifierGroup,
        deleteModifierGroup,

        createArea: withDomainRefresh(createArea, ['salonConfig']),
        updateArea: withDomainRefresh(updateArea, ['salonConfig']),
        toggleAreaActive: withDomainRefresh(toggleAreaActive, ['salonConfig']),
        deleteArea: withDomainRefresh(deleteArea, ['salonConfig']),
        createTable,
        updateTable,
        deleteTable,
        setTableStatus,
        liberateTable,
        createPrepStation: withDomainRefresh(createPrepStation, ['salonConfig']),
        updatePrepStation: withDomainRefresh(updatePrepStation, ['salonConfig']),
        togglePrepStationActive: withDomainRefresh(togglePrepStationActive, ['salonConfig']),
        logAuditAction,

        quickSaleConfig,
        saveQuickSaleConfig,

        createOrder,
        addRoundToOrder,
        cancelOrder,
        updateComandaStatus,
        updateComandaItemStatus,
        closeAndPayOrder,
        updateOrderItems,
        toggleOrderItemCancelled,
        openCashShift,
        addCashBase,
        updateCashBase,
        deleteCashBase,
        closeCashShift,
        addCashMovement: withDomainRefresh(addCashMovement, ['cashMovements']),
        registerCashClosure: withDomainRefresh(registerCashClosure, ['cashClosures']),
        updateCashClosureValues: withDomainRefresh(updateCashClosureValues, ['cashClosures']),
        deleteLastCashClosure: withDomainRefresh(deleteLastCashClosure, ['cashClosures']),
        updateInventoryStock: withDomainRefresh(updateInventoryStock, ['inventoryItems', 'inventoryMovements']),
        createInventoryItem: withDomainRefresh(createInventoryItem, ['inventoryItems']),
        produceInventoryItem: withDomainRefresh(produceInventoryItem, ['inventoryItems', 'inventoryMovements', 'productionLogs']),
        cancelProductionLog: withDomainRefresh(cancelProductionLog, ['inventoryItems', 'inventoryMovements', 'productionLogs']),
        deleteInventoryItem: withDomainRefresh(deleteInventoryItem, ['inventoryItems']),
        restoreInventoryItem: withDomainRefresh(restoreInventoryItem, ['inventoryItems']),
        updateTableStatus,

        // Módulo 11: Compras y Proveedores
        suppliers,
        purchases,
        expenses,
        supplierAdvances,
        purchasePayments,
        supplierAdvanceReintegros,
        createSupplier: withDomainRefresh(createSupplier, ['suppliers']),
        updateSupplier: withDomainRefresh(updateSupplier, ['suppliers']),
        toggleSupplierStatus: withDomainRefresh(toggleSupplierStatus, ['suppliers']),
        createPurchase: withDomainRefresh(createPurchase, ['purchases', 'inventoryItems', 'inventoryMovements', 'supplierAdvances', 'purchasePayments']),
        createExpense: withDomainRefresh(createExpense, ['expenses']),
        createSupplierAdvance: withDomainRefresh(createSupplierAdvance, ['supplierAdvances']),
        registerSupplierAdvanceReintegro: withDomainRefresh(registerSupplierAdvanceReintegro, ['supplierAdvances', 'supplierAdvanceReintegros']),
        voidSupplierAdvance: withDomainRefresh(voidSupplierAdvance, ['supplierAdvances']),
        addPurchasePayment: withDomainRefresh(addPurchasePayment, ['purchases', 'purchasePayments', 'supplierAdvances']),
        editPurchasePayment: withDomainRefresh(editPurchasePayment, ['purchases', 'purchasePayments']),
        voidPurchasePayment: withDomainRefresh(voidPurchasePayment, ['purchases', 'purchasePayments', 'supplierAdvances']),
        cancelPurchase: withDomainRefresh(cancelPurchase, ['purchases', 'inventoryItems', 'inventoryMovements']),

        // Módulo 12: Clientes y Fidelización
        customers,
        loyaltyTransactions,
        createCustomer: withDomainRefresh(createCustomer, ['customers', 'loyaltyTransactions']),
        updateCustomer: withDomainRefresh(updateCustomer, ['customers']),
        toggleCustomerStatus: withDomainRefresh(toggleCustomerStatus, ['customers']),
        adjustCustomerPoints: withDomainRefresh(adjustCustomerPoints, ['customers', 'loyaltyTransactions']),

        // Módulos Separados, Cartera y Abonos
        separados,
        cartera,
        abonos,
        createSeparado: withDomainRefresh(createSeparado, ['separados', 'abonos']),
        registerSeparadoAbono: withDomainRefresh(registerSeparadoAbono, ['separados', 'abonos']),
        sendSeparadoToKitchen: withDomainRefresh(sendSeparadoToKitchen, ['separados']),
        finalizeSeparado: withDomainRefresh(finalizeSeparado, ['separados', 'inventoryItems', 'inventoryMovements']),
        cancelSeparado: withDomainRefresh(cancelSeparado, ['separados']),
        createCarteraRecord: withDomainRefresh(createCarteraRecord, ['cartera', 'abonos']),
        sendOrderToCartera: withDomainRefresh(sendOrderToCartera, ['cartera', 'ordersHistory']),
        registerCarteraAbono: withDomainRefresh(registerCarteraAbono, ['cartera', 'abonos']),
        editAbono: withDomainRefresh(editAbono, ['abonos', 'cartera', 'separados']),
        voidAbono: withDomainRefresh(voidAbono, ['abonos', 'cartera', 'separados']),
        cancelCarteraRecord: withDomainRefresh(cancelCarteraRecord, ['cartera', 'abonos']),
        deleteCarteraRecord: withDomainRefresh(deleteCarteraRecord, ['cartera', 'abonos']),
        toggleCarteraItemPaidChecked: withDomainRefresh(toggleCarteraItemPaidChecked, ['cartera']),
        addProductsToCarteraRecord: withDomainRefresh(addProductsToCarteraRecord, ['cartera', 'inventoryItems', 'inventoryMovements']),

        // Medios de Pago
        paymentMethods,
        createPaymentMethod: withDomainRefresh(createPaymentMethod, ['paymentMethods']),
        updatePaymentMethod: withDomainRefresh(updatePaymentMethod, ['paymentMethods']),
        deletePaymentMethod: withDomainRefresh(deletePaymentMethod, ['paymentMethods']),
        togglePaymentMethodStatus: withDomainRefresh(togglePaymentMethodStatus, ['paymentMethods']),

        // Otros Ingresos
        otherIncomes,
        createOtherIncome: withDomainRefresh(createOtherIncome, ['otherIncomes']),
        updateOtherIncome: withDomainRefresh(updateOtherIncome, ['otherIncomes']),
        voidOtherIncome: withDomainRefresh(voidOtherIncome, ['otherIncomes']),
        voidPayment: withDomainRefresh(voidPayment, ['payments', 'ordersHistory']),

        // Carga bajo demanda por vista
        ensureViewDataLoaded,
        refreshDataDomains,
        isSyncingViewData,

        clearAllTransactionalRecords: async () => {
          if (actionLoading) throw new Error('Operación en proceso');
          setActionLoading(true);
          try {
            const collectionsToClear = [
              'orders',
              'comandas',
              'payments',
              'cashShifts',
              'cashMovements',
              'purchases',
              'supplierAdvances',
              'purchasePayments',
              'loyaltyTransactions',
              'separados',
              'cartera',
              'abonos',
              'other_incomes',
              'expenses',
              'auditLogs',
              'audit_logs',
              'inventoryMovements',
              'customers',
            ];

            for (const colName of collectionsToClear) {
              try {
                const snap = await getDocs(collection(db, colName));
                for (const d of snap.docs) {
                  await deleteDoc(doc(db, colName, d.id)).catch((delErr) => {
                    console.warn(`Error eliminando documento ${d.id} de ${colName}:`, delErr);
                  });
                }
              } catch (colErr) {
                console.warn(`No se pudo vaciar la colección ${colName}:`, colErr);
              }
            }

            // Preservar siempre la configuración real de sucursales, usuarios, catálogo y menú del día (NO sobrescribir branches)
            // Reset tables to 'libre' conservando su configuración real y branchId actual
            try {
              const tablesSnap = await getDocs(collection(db, 'tables'));
              for (const tDoc of tablesSnap.docs) {
                await updateDoc(doc(db, 'tables', tDoc.id), {
                  status: 'libre',
                  currentOrderId: null,
                  hasOpenTab: false,
                  currentBillAmount: 0,
                  assignedWaiterName: null,
                  openedAt: null,
                  updatedAt: new Date().toISOString(),
                }).catch(() => {});
              }
            } catch (tErr) {
              console.warn('Error restableciendo mesas:', tErr);
            }

            // Create initial active shift for Restrepo (Valle)
            const now = new Date().toISOString();
            const initialShiftId = `shift-sede-buga-${Date.now()}`;
            const initialShift: CashShift = {
              id: initialShiftId,
              branchId: 'sede-buga',
              cashierId: staffName,
              cashierName: staffName,
              openedAt: now,
              closedAt: null,
              initialCash: 500000,
              salesCash: 0,
              salesCard: 0,
              salesTransfer: 0,
              inflowCash: 0,
              outflowCash: 0,
              expectedCash: 500000,
              actualCash: null,
              difference: null,
              status: 'abierto',
              notes: 'Apertura de turno inicial para Restrepo (Valle)',
            };
            await setDoc(doc(db, 'cashShifts', initialShiftId), initialShift);

            // Audit log
            const auditRef = doc(collection(db, 'auditLogs'));
            await setDoc(auditRef, {
              id: auditRef.id,
              branchId: 'sede-buga',
              entityType: 'branch',
              entityId: 'sede-buga',
              entityName: 'Sede Restrepo (Valle)',
              action: 'delete',
              details: 'Limpieza de datos demo y registros de prueba completada con éxito',
              userId: staffName,
              userName: staffName,
              timestamp: now,
            });

            // Reiniciar caché local de dominios históricos
            lastLoadedAtRef.current = {};
            lastOrderNumberRef.current = null;
            setHistoricalOrders([]);
            setHistoricalComandas([]);
            setPayments([]);
            setCashMovements([]);
            setPurchases([]);
            setSupplierAdvances([]);
            setPurchasePayments([]);
            setLoyaltyTransactions([]);
            setSeparados([]);
            setCartera([]);
            setAbonos([]);
            setOtherIncomes([]);
            setExpenses([]);
            setAuditLogs([]);
            setInventoryMovements([]);
            setCustomers([]);
          } catch (err: any) {
            console.error('Error clearing transactional records:', err);
            throw new Error(err.message || 'Error al limpiar los registros.');
          } finally {
            setActionLoading(false);
          }
        },
      }}
    >
      {children}
    </RestaurantContext.Provider>
  );
};

export const useRestaurant = () => {
  const context = useContext(RestaurantContext);
  if (!context) {
    throw new Error('useRestaurant debe usarse dentro de un RestaurantProvider');
  }
  return context;
};