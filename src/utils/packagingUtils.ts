/**
 * SISTEMA COLMENA RESTAURANTE
 * Lógica pura para empaque / para llevar por producto en pedidos:
 * - Almuerzo / Menú del Día completo (con sopa): +$2.000 COP por unidad.
 * - Almuerzo / Menú del Día sin sopa: +$1.000 COP por unidad.
 * - Otros productos: valor libre editable por el usuario (por defecto $0).
 */

import {
  CustomizedItemSelection,
  ModifierGroup,
  OrderItem,
  Product,
  SelectedModifierDetail,
} from '../types';

export const DAILY_MENU_COMPLETE_PACKAGING_FEE = 2000;
export const DAILY_MENU_NO_SOUP_PACKAGING_FEE = 1000;

function normalizeText(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Determina si un producto o ítem de pedido corresponde al Almuerzo / Menú del Día.
 */
export function isDailyMenuTarget(params: {
  productId?: string;
  menuItemId?: string;
  productName?: string;
  name?: string;
  isDailyMenu?: boolean;
  selectedModifiers?: SelectedModifierDetail[];
}): boolean {
  if (params.isDailyMenu === true) return true;

  const id = params.productId || params.menuItemId || '';
  if (id === 'prod-almuerzo-del-dia') return true;

  const normName = normalizeText(params.productName || params.name || '');
  if (
    normName.includes('menu del dia') ||
    normName.includes('almuerzo del dia') ||
    normName.includes('almuerzo ejecutivo')
  ) {
    return true;
  }

  if (
    params.selectedModifiers?.some((m) =>
      (m.groupId || '').toLowerCase().startsWith('grp-almuerzo-')
    )
  ) {
    return true;
  }

  return false;
}

/**
 * Identifica si un grupo de modificadores corresponde a la categoría de Sopa.
 */
export function isSoupModifierGroup(group: Pick<ModifierGroup, 'id' | 'name'>): boolean {
  const id = normalizeText(group.id);
  const name = normalizeText(group.name);
  return (
    id === 'grp-almuerzo-sopa' ||
    id.includes('sopa') ||
    name.includes('sopa') ||
    name.includes('caldo')
  );
}

/**
 * Verifica si el nombre de una opción indica ausencia de sopa ("Sin sopa", "No incluye", etc.).
 */
function isNoSoupOptionName(optionName: string): boolean {
  const norm = normalizeText(optionName);
  return (
    norm.startsWith('sin sopa') ||
    norm.startsWith('sin caldo') ||
    norm.startsWith('no sopa') ||
    norm.includes('sin sopa') ||
    norm.includes('no incluye')
  );
}

/**
 * Evalúa si la configuración actual en ProductCustomizeModal incluye sopa.
 */
export function doesDailyMenuSelectionHaveSoup(
  allGroups: ModifierGroup[],
  selectedModifierIds: Record<string, string[]>
): boolean {
  const activeGroups = (allGroups || []).filter((g) => g.isActive !== false);
  const soupGroup = activeGroups.find((g) => isSoupModifierGroup(g));

  // Si no existe categoría de sopa activa, el almuerzo no lleva sopa
  if (!soupGroup) return false;

  const activeOpts = (soupGroup.options || []).filter((o) => o.isActive !== false);
  const selectedIds = (selectedModifierIds[soupGroup.id] || []).filter((id) =>
    activeOpts.some((o) => o.id === id)
  );

  if (selectedIds.length === 0) return false;

  const selectedOpts = activeOpts.filter((o) => selectedIds.includes(o.id));
  return selectedOpts.some((o) => !isNoSoupOptionName(o.name));
}

/**
 * Evalúa si un ítem ya agregado al carrito/pedido incluye sopa a partir de sus modificadores.
 */
export function doesDailyMenuModifiersHaveSoup(
  selectedModifiers?: SelectedModifierDetail[]
): boolean {
  if (!selectedModifiers || selectedModifiers.length === 0) {
    // Sin modificadores cargados, asumimos almuerzo completo por defecto
    return true;
  }

  const soupMods = selectedModifiers.filter((m) => {
    const gId = normalizeText(m.groupId);
    const gName = normalizeText(m.groupName);
    const optId = normalizeText(m.optionId);
    const optName = normalizeText(m.optionName);
    return (
      gId === 'grp-almuerzo-sopa' ||
      gId.includes('sopa') ||
      gName.includes('sopa') ||
      gName.includes('caldo') ||
      optId.includes('sopa') ||
      optName.includes('sopa')
    );
  });

  if (soupMods.length === 0) {
    // Tiene modificadores del almuerzo pero ninguno de sopa -> sin sopa
    return false;
  }

  return soupMods.some((m) => {
    const optId = normalizeText(m.optionId);
    if (optId.startsWith('none-')) return false;
    if (isNoSoupOptionName(m.optionName || '')) return false;
    return true;
  });
}

/**
 * Retorna el costo de empaque por defecto al marcar "Empacar / Para llevar"
 * dentro del modal de personalización de producto.
 */
export function getDefaultPackagingFeeForCustomization(params: {
  product: Pick<Product, 'id' | 'name' | 'isDailyMenu'>;
  allGroups: ModifierGroup[];
  selectedModifierIds: Record<string, string[]>;
}): number {
  const isDaily = isDailyMenuTarget({
    productId: params.product.id,
    productName: params.product.name,
    isDailyMenu: params.product.isDailyMenu,
  });

  if (!isDaily) return 0;

  const hasSoup = doesDailyMenuSelectionHaveSoup(
    params.allGroups,
    params.selectedModifierIds
  );

  return hasSoup
    ? DAILY_MENU_COMPLETE_PACKAGING_FEE
    : DAILY_MENU_NO_SOUP_PACKAGING_FEE;
}

/**
 * Retorna el costo de empaque por defecto para un ítem de carrito o de pedido.
 */
export function getDefaultPackagingFeeForItem(
  item: {
    productId?: string;
    menuItemId?: string;
    productName?: string;
    name?: string;
    isDailyMenu?: boolean;
    selectedModifiers?: SelectedModifierDetail[];
  },
  isDailyMenuHint?: boolean
): number {
  const isDaily =
    isDailyMenuHint === true ||
    isDailyMenuTarget({
      productId: item.productId,
      menuItemId: item.menuItemId,
      productName: item.productName,
      name: item.name,
      isDailyMenu: item.isDailyMenu,
      selectedModifiers: item.selectedModifiers,
    });

  if (!isDaily) return 0;

  return doesDailyMenuModifiersHaveSoup(item.selectedModifiers)
    ? DAILY_MENU_COMPLETE_PACKAGING_FEE
    : DAILY_MENU_NO_SOUP_PACKAGING_FEE;
}

/**
 * Sanitiza el valor ingresado en el input de costo de empaque a entero >= 0 en COP.
 */
export function sanitizePackagingFee(raw: string | number | null | undefined): number {
  if (raw === '' || raw === null || raw === undefined) return 0;
  const num = typeof raw === 'number' ? raw : Number(String(raw).replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num);
}

/**
 * Aplica el cambio del checkbox "Empacar / Para llevar" sobre un ítem del carrito
 * recalculando unitPrice y totalPrice sin acumular recargos duplicados.
 */
export function applyTakeoutToggleToSelection(
  item: CustomizedItemSelection,
  isTakeout: boolean,
  isDailyMenuHint?: boolean
): CustomizedItemSelection {
  const prevFee = item.isTakeout ? sanitizePackagingFee(item.packagingFee) : 0;
  const baseUnitWithoutPackaging = Math.max(0, (item.unitPrice || 0) - prevFee);

  const nextFee = isTakeout
    ? getDefaultPackagingFeeForItem(item, isDailyMenuHint)
    : 0;

  const nextUnitPrice = baseUnitWithoutPackaging + nextFee;
  const qty = Math.max(1, item.quantity || 1);

  return {
    ...item,
    isTakeout,
    packagingFee: nextFee,
    unitPrice: nextUnitPrice,
    totalPrice: nextUnitPrice * qty,
  };
}

/**
 * Actualiza el valor manual de costo de empaque de un ítem en el carrito.
 */
export function applyPackagingFeeToSelection(
  item: CustomizedItemSelection,
  rawFee: string | number
): CustomizedItemSelection {
  const prevFee = item.isTakeout ? sanitizePackagingFee(item.packagingFee) : 0;
  const baseUnitWithoutPackaging = Math.max(0, (item.unitPrice || 0) - prevFee);
  const nextFee = sanitizePackagingFee(rawFee);
  const isTakeout = item.isTakeout || nextFee > 0;
  const nextUnitPrice = baseUnitWithoutPackaging + (isTakeout ? nextFee : 0);
  const qty = Math.max(1, item.quantity || 1);

  return {
    ...item,
    isTakeout,
    packagingFee: isTakeout ? nextFee : 0,
    unitPrice: nextUnitPrice,
    totalPrice: nextUnitPrice * qty,
  };
}

/**
 * Actualiza empaque / para llevar en un OrderItem persistido (ej. desde Cobro).
 */
export function applyTakeoutUpdateToOrderItem(
  item: OrderItem,
  isTakeout: boolean,
  rawFee?: string | number,
  isDailyMenuHint?: boolean
): OrderItem {
  const prevFee = item.isTakeout ? sanitizePackagingFee(item.packagingFee) : 0;
  const basePriceWithoutPackaging = Math.max(0, (item.price || 0) - prevFee);

  let nextFee = 0;
  if (isTakeout) {
    nextFee =
      rawFee !== undefined
        ? sanitizePackagingFee(rawFee)
        : getDefaultPackagingFeeForItem(item, isDailyMenuHint);
  }

  return {
    ...item,
    isTakeout,
    packagingFee: nextFee,
    price: basePriceWithoutPackaging + nextFee,
  };
}
