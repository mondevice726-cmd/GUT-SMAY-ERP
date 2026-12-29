import {
  collection,
  doc,
  addDoc,
  setDoc,
  runTransaction,
  increment,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

export async function addWorkshop(db, { name, phone = "", address = "" }) {
  const ref = await addDoc(collection(db, "workshops"), {
    name: name.trim(),
    phone: phone.trim(),
    address: address.trim(),
    active: true,
    totalDue: 0,
    totalPaid: 0,
    balance: 0,
    createdAt: serverTimestamp()
  });
  return ref.id;
}

export async function dispatchFabricRoll(db, {
  workshopId,
  fabricName,
  unit,
  quantity,
  unitPrice
}) {
  if (!["kg", "m"].includes(unit)) throw new Error("الوحدة خاصها تكون kg أو m");
  const qty = Number(quantity);
  const price = Number(unitPrice);
  const totalFabricValue = qty * price;

  const ref = await addDoc(collection(db, "fabricMovements"), {
    workshopId,
    fabricName: fabricName.trim(),
    unit,
    quantity: qty,
    unitPrice: price,
    totalFabricValue,
    status: "dispatched",
    createdAt: serverTimestamp()
  });

  return { id: ref.id, totalFabricValue };
}

export async function settleWorkshopBatch(db, {
  workshopId,
  productId = null,
  batchGrossValue,
  deductedFabricValue = 0,
  paymentNow = 0,
  note = ""
}) {
  const gross = Number(batchGrossValue);
  const fabricDeducted = Number(deductedFabricValue);
  const paid = Number(paymentNow);
  const netWorkshopDue = Math.max(0, gross - fabricDeducted);

  await runTransaction(db, async (tx) => {
    const wsRef = doc(db, "workshops", workshopId);
    const wsSnap = await tx.get(wsRef);
    if (!wsSnap.exists()) throw new Error("المعمل غير موجود");

    const currentDue = Number(wsSnap.data().totalDue || 0);
    const currentPaid = Number(wsSnap.data().totalPaid || 0);
    const nextDue = currentDue + netWorkshopDue;
    const nextPaid = currentPaid + paid;
    const nextBalance = nextDue - nextPaid;

    tx.update(wsRef, {
      totalDue: nextDue,
      totalPaid: nextPaid,
      balance: nextBalance,
      updatedAt: serverTimestamp()
    });

    const settlementRef = doc(collection(db, "workshopSettlements"));
    tx.set(settlementRef, {
      workshopId,
      productId,
      batchGrossValue: gross,
      deductedFabricValue: fabricDeducted,
      netWorkshopDue,
      paymentAmount: paid,
      balanceAfter: nextBalance,
      note: note.trim(),
      createdAt: serverTimestamp()
    });

    if (paid > 0) {
      const cashRef = doc(db, "cashbox", "main");
      tx.set(cashRef, { balance: increment(-paid) }, { merge: true });
    }
  });

  return { netWorkshopDue, paymentNow: paid };
}

export async function upsertProductWithProfit(db, productId, {
  name,
  stockDerbOmar = 0,
  fabricCostPerUnit = 0,
  workshopNetPerUnit = 0,
  extraCostPerUnit = 0,
  derbOmarSalePrice = 0
}) {
  const unitCost =
    Number(fabricCostPerUnit) +
    Number(workshopNetPerUnit) +
    Number(extraCostPerUnit);
  const salePrice = Number(derbOmarSalePrice);
  const unitProfit = salePrice - unitCost;

  await setDoc(doc(db, "products", productId), {
    name: name.trim(),
    stockDerbOmar: Number(stockDerbOmar),
    fabricCostPerUnit: Number(fabricCostPerUnit),
    workshopNetPerUnit: Number(workshopNetPerUnit),
    extraCostPerUnit: Number(extraCostPerUnit),
    unitCost,
    derbOmarSalePrice: salePrice,
    unitProfit,
    updatedAt: serverTimestamp()
  }, { merge: true });

  return { unitCost, unitProfit };
}

export async function saveCustomer(db, customerId, { name, phone, address }) {
  const ref = customerId ? doc(db, "customers", customerId) : doc(collection(db, "customers"));
  await setDoc(ref, {
    name: name.trim(),
    phone: phone.trim(),
    address: address.trim(),
    totalPurchases: increment(0),
    creditBalance: increment(0),
    updatedAt: serverTimestamp()
  }, { merge: true });
  return ref.id;
}

export async function recordWholesaleSale(db, {
  productId,
  customerId,
  quantity,
  salePrice,
  isCredit = false
}) {
  const qty = Number(quantity);
  const price = Number(salePrice);
  const totalSale = qty * price;
  let netProfit = 0;

  await runTransaction(db, async (tx) => {
    const prodRef = doc(db, "products", productId);
    const custRef = doc(db, "customers", customerId);
    const prodSnap = await tx.get(prodRef);
    if (!prodSnap.exists()) throw new Error("المنتوج غير موجود");

    const prod = prodSnap.data();
    const unitCost = Number(prod.unitCost || 0);
    const currentStock = Number(prod.stockDerbOmar || 0);
    if (currentStock < qty) throw new Error("الرصيد في درب عمر غير كافٍ");

    netProfit = (price - unitCost) * qty;

    tx.update(prodRef, {
      stockDerbOmar: currentStock - qty,
      updatedAt: serverTimestamp()
    });

    tx.set(custRef, {
      totalPurchases: increment(totalSale),
      creditBalance: increment(isCredit ? totalSale : 0),
      lastOrderAt: serverTimestamp()
    }, { merge: true });

    if (!isCredit) {
      const cashRef = doc(db, "cashbox", "main");
      tx.set(cashRef, { balance: increment(totalSale) }, { merge: true });
    }

    const saleRef = doc(collection(db, "sales"));
    tx.set(saleRef, {
      productId,
      customerId,
      quantity: qty,
      salePrice: price,
      unitCost,
      totalSale,
      netProfit,
      isCredit,
      createdAt: serverTimestamp()
    });
  });

  return { totalSale, netProfit };
}
