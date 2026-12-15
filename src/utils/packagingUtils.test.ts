import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAILY_MENU_COMPLETE_PACKAGING_FEE,
  DAILY_MENU_NO_SOUP_PACKAGING_FEE,
  applyPackagingFeeToSelection,
  applyTakeoutToggleToSelection,
  applyTakeoutUpdateToOrderItem,
  getDefaultPackagingFeeForCustomization,
  getDefaultPackagingFeeForItem,
  sanitizePackagingFee,
} from './packagingUtils';
import { CustomizedItemSelection, ModifierGroup, OrderItem, Product } from '../types';

const dailyMenuGroups: ModifierGroup[] = [
  {
    id: 'grp-almuerzo-sopa',
    name: 'Sopa',
    selectionType: 'single',
    minSelections: 0,
    maxSelections: 1,
    isRequired: false,
    isActive: true,
    noSelectionDiscount: 2000,
    options: [
      { id: 'opt-sopa-pastas', name: 'Sopa de Pastas', priceSurcharge: 0, isActive: true, isDefault: true },
      { id: 'opt-sopa-sancocho', name: 'Sancocho Valluno', priceSurcharge: 0, isActive: true },
    ],
  },
  {
    id: 'grp-almuerzo-carne',
    name: 'Carne',
    selectionType: 'single',
    minSelections: 0,
    maxSelections: 1,
    isRequired: false,
    isActive: true,
    options: [
      { id: 'opt-carne-res', name: 'Carne Asada', priceSurcharge: 0, isActive: true, isDefault: true },
    ],
  },
];

const dailyMenuProduct: Pick<Product, 'id' | 'name' | 'isDailyMenu'> = {
  id: 'prod-almuerzo-del-dia',
  name: 'Menú del Día',
  isDailyMenu: true,
};

const regularProduct: Pick<Product, 'id' | 'name' | 'isDailyMenu'> = {
  id: 'prod-burger-colmena',
  name: 'Hamburguesa Colmena',
  isDailyMenu: false,
};

test('Almuerzo del día completo (con sopa) cobra $2.000 de empaque por defecto', () => {
  const fee = getDefaultPackagingFeeForCustomization({
    product: dailyMenuProduct,
    allGroups: dailyMenuGroups,
    selectedModifierIds: {
      'grp-almuerzo-sopa': ['opt-sopa-pastas'],
      'grp-almuerzo-carne': ['opt-carne-res'],
    },
  });
  assert.equal(fee, DAILY_MENU_COMPLETE_PACKAGING_FEE);
  assert.equal(fee, 2000);
});

test('Almuerzo del día sin sopa cobra $1.000 de empaque por defecto', () => {
  const fee = getDefaultPackagingFeeForCustomization({
    product: dailyMenuProduct,
    allGroups: dailyMenuGroups,
    selectedModifierIds: {
      'grp-almuerzo-sopa': [],
      'grp-almuerzo-carne': ['opt-carne-res'],
    },
  });
  assert.equal(fee, DAILY_MENU_NO_SOUP_PACKAGING_FEE);
  assert.equal(fee, 1000);
});

test('Producto regular cobra $0 por defecto al activar empaque (valor libre)', () => {
  const fee = getDefaultPackagingFeeForCustomization({
    product: regularProduct,
    allGroups: [],
    selectedModifierIds: {},
  });
  assert.equal(fee, 0);
});

test('applyTakeoutToggleToSelection aplica +$2.000 o +$1.000 según sopa y revierte exactamente al desmarcar', () => {
  const completeLunch: CustomizedItemSelection = {
    lineItemId: 'line-1',
    productId: 'prod-almuerzo-del-dia',
    productName: 'Menú del Día',
    basePrice: 16000,
    quantity: 2,
    unitPrice: 16000,
    totalPrice: 32000,
    selectedModifiers: [
      {
        groupId: 'grp-almuerzo-sopa',
        groupName: 'Sopa',
        optionId: 'opt-sopa-pastas',
        optionName: 'Sopa de Pastas',
        priceSurcharge: 0,
      },
      {
        groupId: 'grp-almuerzo-carne',
        groupName: 'Carne',
        optionId: 'opt-carne-res',
        optionName: 'Carne Asada',
        priceSurcharge: 0,
      },
    ],
  };

  const packedComplete = applyTakeoutToggleToSelection(completeLunch, true);
  assert.equal(packedComplete.isTakeout, true);
  assert.equal(packedComplete.packagingFee, 2000);
  assert.equal(packedComplete.unitPrice, 18000);
  assert.equal(packedComplete.totalPrice, 36000);

  // Desmarcar resta exactamente los 2.000 por unidad
  const unpacked = applyTakeoutToggleToSelection(packedComplete, false);
  assert.equal(unpacked.isTakeout, false);
  assert.equal(unpacked.packagingFee, 0);
  assert.equal(unpacked.unitPrice, 16000);
  assert.equal(unpacked.totalPrice, 32000);

  // Almuerzo sin sopa (omisión con none-grp-almuerzo-sopa)
  const noSoupLunch: CustomizedItemSelection = {
    lineItemId: 'line-2',
    productId: 'prod-almuerzo-del-dia',
    productName: 'Menú del Día',
    basePrice: 16000,
    quantity: 1,
    unitPrice: 14000,
    totalPrice: 14000,
    selectedModifiers: [
      {
        groupId: 'grp-almuerzo-sopa',
        groupName: 'Sopa',
        optionId: 'none-grp-almuerzo-sopa',
        optionName: 'Sin Sopa (-$2.000)',
        priceSurcharge: -2000,
      },
      {
        groupId: 'grp-almuerzo-carne',
        groupName: 'Carne',
        optionId: 'opt-carne-res',
        optionName: 'Carne Asada',
        priceSurcharge: 0,
      },
    ],
  };

  assert.equal(getDefaultPackagingFeeForItem(noSoupLunch), 1000);
  const packedNoSoup = applyTakeoutToggleToSelection(noSoupLunch, true);
  assert.equal(packedNoSoup.isTakeout, true);
  assert.equal(packedNoSoup.packagingFee, 1000);
  assert.equal(packedNoSoup.unitPrice, 15000);
  assert.equal(packedNoSoup.totalPrice, 15000);
});

test('applyPackagingFeeToSelection permite valor manual de empaque sin duplicar recargo anterior', () => {
  const burger: CustomizedItemSelection = {
    lineItemId: 'line-burger',
    productId: 'prod-burger-colmena',
    productName: 'Hamburguesa Colmena',
    basePrice: 36000,
    quantity: 2,
    unitPrice: 36000,
    totalPrice: 72000,
  };

  const marked = applyTakeoutToggleToSelection(burger, true);
  assert.equal(marked.packagingFee, 0);
  assert.equal(marked.unitPrice, 36000);

  const with1500 = applyPackagingFeeToSelection(marked, '1500');
  assert.equal(with1500.packagingFee, 1500);
  assert.equal(with1500.unitPrice, 37500);
  assert.equal(with1500.totalPrice, 75000);

  const changedTo2500 = applyPackagingFeeToSelection(with1500, '2500');
  assert.equal(changedTo2500.packagingFee, 2500);
  assert.equal(changedTo2500.unitPrice, 38500);
  assert.equal(changedTo2500.totalPrice, 77000);

  assert.equal(sanitizePackagingFee('-500'), 0);
  assert.equal(sanitizePackagingFee(''), 0);
});

test('applyTakeoutUpdateToOrderItem actualiza correctamente un OrderItem en Cobro', () => {
  const orderItem: OrderItem = {
    id: 'oi-1',
    menuItemId: 'prod-almuerzo-del-dia',
    name: 'Menú del Día',
    price: 16000,
    quantity: 1,
    station: 'cocina_caliente',
    roundNumber: 1,
    sentToKitchen: true,
    selectedModifiers: [
      {
        groupId: 'grp-almuerzo-sopa',
        groupName: 'Sopa',
        optionId: 'opt-sopa-pastas',
        optionName: 'Sopa de Pastas',
        priceSurcharge: 0,
      },
    ],
  };

  const packed = applyTakeoutUpdateToOrderItem(orderItem, true);
  assert.equal(packed.isTakeout, true);
  assert.equal(packed.packagingFee, 2000);
  assert.equal(packed.price, 18000);

  const customFee = applyTakeoutUpdateToOrderItem(packed, true, 1500);
  assert.equal(customFee.packagingFee, 1500);
  assert.equal(customFee.price, 17500);

  const removed = applyTakeoutUpdateToOrderItem(customFee, false);
  assert.equal(removed.isTakeout, false);
  assert.equal(removed.packagingFee, 0);
  assert.equal(removed.price, 16000);
});
