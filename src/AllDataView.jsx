import React, { useMemo, useState, useRef } from 'react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { useReactToPrint } from 'react-to-print';
import {
  Database,
  FileSpreadsheet,
  FileText,
  Printer,
  Landmark,
  Package,
  Truck,
  ArrowRightLeft,
  Users,
  Archive,
  Settings,
  CheckSquare,
  Square,
  Calendar,
  MonitorSmartphone,
  Clock,
  ChevronDown,
  ChevronUp
} from 'lucide-react';

const formatCurrency = (amount) => {
  const num = parseFloat(amount || 0);
  return `${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MAD`;
};

const formatDateTime = (date) => {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.toISOString().split('T')[0]} ${d.toTimeString().slice(0, 8)}`;
};

const safeText = (val) => {
  if (val === null || val === undefined) return '';
  return String(val);
};

const matchesDateRange = (dateStr, dateStart, dateEnd) => {
  if (!dateStart && !dateEnd) return true;
  if (!dateStr) return false;
  const normalized = String(dateStr).slice(0, 10);
  if (dateStart && normalized < dateStart) return false;
  if (dateEnd && normalized > dateEnd) return false;
  return true;
};

// Sanitize sheet names for Excel (max 31 chars, no \ / ? * [ ])
const makeSheetName = (name) => name.replace(/[\\/?*[\]:]/g, '').slice(0, 31);

// Auto-size columns for SheetJS worksheets
const autoFitColumns = (rows, headers) => {
  const keys = headers || (rows.length > 0 ? Object.keys(rows[0]) : []);
  return keys.map((key) => {
    const headerLen = String(key).length;
    const maxDataLen = rows.reduce((max, row) => {
      const val = row[key] !== null && row[key] !== undefined ? String(row[key]) : '';
      return Math.max(max, val.length);
    }, 0);
    return { wch: Math.min(Math.max(headerLen, maxDataLen) + 3, 45) };
  });
};

const SECTION_DEFS = [
  { id: 'summary', label: 'Summary Snapshot', group: 'core' },
  { id: 'treasury', label: 'Treasury & Banks (Current Balances)', group: 'core' },
  { id: 'physical_stock', label: 'Physical Stock / Inventory', group: 'physical' },
  { id: 'physical_suppliers', label: 'Physical Suppliers & Debts', group: 'physical' },
  { id: 'physical_transactions', label: 'Physical Transactions (Active)', group: 'physical' },
  { id: 'archived_transactions', label: 'Archived Physical Transactions', group: 'physical' },
  { id: 'digital_stock', label: 'Digital Stock / Products', group: 'digital' },
  { id: 'digital_suppliers', label: 'Digital Suppliers (Panels) & Debts', group: 'digital' },
  { id: 'digital_subscriptions', label: 'Digital Subscriptions', group: 'digital' },
  { id: 'digital_transactions', label: 'Digital Transactions', group: 'digital' },
  { id: 'configs', label: 'Delivery & Packaging Config', group: 'physical' }
];

const AllDataView = ({
  transactions = [],
  inventory = [],
  suppliers = [],
  bankAccounts = [],
  digitalInventory = [],
  digitalTransactions = [],
  digitalSuppliers = [],
  subscriptions = [],
  deliveryConfig = [],
  packagingConfig = []
}) => {
  const [scope, setScope] = useState('all'); // 'all' | 'physical' | 'digital'
  const [dateStart, setDateStart] = useState('');
  const [dateEnd, setDateEnd] = useState('');
  const [selectedSections, setSelectedSections] = useState(() =>
    SECTION_DEFS.reduce((acc, s) => ({ ...acc, [s.id]: true }), {})
  );
  const [activePreviewTab, setActivePreviewTab] = useState('treasury');
  const [showSectionFilter, setShowSectionFilter] = useState(false);
  const [snapshotTime, setSnapshotTime] = useState(() => new Date());
  const printRef = useRef(null);

  const handlePrint = useReactToPrint({
    contentRef: printRef,
    documentTitle: `Mabox_All_Data_${new Date().toISOString().split('T')[0]}`
  });

  const isSectionEnabled = (sectionId) => {
    if (!selectedSections[sectionId]) return false;
    const def = SECTION_DEFS.find((s) => s.id === sectionId);
    if (!def) return false;
    if (scope === 'physical' && def.group === 'digital') return false;
    if (scope === 'digital' && def.group === 'physical') return false;
    return true;
  };

  const toggleSection = (id) => {
    setSelectedSections((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleAllSections = (checked) => {
    setSelectedSections(SECTION_DEFS.reduce((acc, s) => ({ ...acc, [s.id]: checked }), {}));
  };

  // --- Helper Lookups ---
  const bankNameById = useMemo(() => {
    const map = {};
    bankAccounts.forEach((b) => {
      map[b.id] = b.name;
    });
    return map;
  }, [bankAccounts]);

  const invNameById = useMemo(() => {
    const map = {};
    inventory.forEach((i) => {
      map[i.id] = i.name;
    });
    return map;
  }, [inventory]);

  const digInvNameById = useMemo(() => {
    const map = {};
    digitalInventory.forEach((i) => {
      map[i.id] = i.name;
    });
    return map;
  }, [digitalInventory]);

  const digSupNameById = useMemo(() => {
    const map = {};
    digitalSuppliers.forEach((s) => {
      map[s.id] = s.name;
    });
    return map;
  }, [digitalSuppliers]);

  // --- Compute Treasury & Bank Account Balances AT THIS MOMENT (exact match to TreasuryManager & DigitalTreasuryManager) ---
  const treasuryRows = useMemo(() => {
    return bankAccounts
      .filter((acc) => {
        const isDigital = Boolean(acc.type?.endsWith('_digital'));
        if (scope === 'physical' && isDigital) return false;
        if (scope === 'digital' && !isDigital) return false;
        return true;
      })
      .map((account) => {
        const isDigital = Boolean(account.type?.endsWith('_digital'));
        const initial = parseFloat(account.initial_balance || 0);
        let inflows = 0;
        let outflows = 0;

        if (isDigital) {
          digitalTransactions.forEach((tx) => {
            if (tx.bank_account_id === account.id) {
              const amt = parseFloat(tx.amount || 0);
              if (tx.type === 'sale') {
                const net = amt - parseFloat(tx.delivery_cost || 0) - parseFloat(tx.packaging_cost || 0);
                inflows += net;
              } else if (tx.type === 'liquidity_add' || tx.type === 'transfer_in') {
                inflows += amt;
              } else if (
                tx.type === 'purchase' ||
                tx.type === 'expense' ||
                tx.type === 'supplier_payment' ||
                tx.type === 'liquidity_remove' ||
                tx.type === 'transfer_out'
              ) {
                outflows += amt;
              }
            }
          });
        } else {
          transactions.forEach((tx) => {
            if (tx.status !== 'completed') return;
            const amt = parseFloat(tx.amount || 0);

            if (tx.bank_account_id === account.id) {
              if (tx.type === 'sale') {
                inflows += amt - parseFloat(tx.delivery_cost || 0) - parseFloat(tx.packaging_cost || 0);
              } else if (tx.type === 'liquidity_add' || tx.type === 'transfer_in') {
                inflows += amt;
              } else if (
                tx.type === 'purchase' ||
                tx.type === 'expense' ||
                tx.type === 'liquidity_remove' ||
                tx.type === 'transfer_out' ||
                tx.type === 'transfer'
              ) {
                outflows += amt;
              }
            }

            if (tx.to_bank_account_id === account.id && tx.type === 'transfer') {
              inflows += amt;
            }
          });
        }

        const currentBalance = initial + inflows - outflows;
        return {
          id: account.id,
          name: account.name,
          mode: isDigital ? 'Digital' : 'Physical',
          type: account.type?.replace('_digital', '') || 'bank',
          initialBalance: initial,
          inflows,
          outflows,
          currentBalance
        };
      });
  }, [bankAccounts, transactions, digitalTransactions, scope]);

  // --- Physical Stock Rows ---
  const physicalStockRows = useMemo(() => {
    return inventory.map((item) => {
      const qty = parseInt(item.quantity || 0, 10);
      const initialQty = parseInt(item.initial_quantity ?? item.quantity ?? 0, 10);
      const threshold = parseInt(item.low_stock_threshold || 5, 10);
      const buyPrice = parseFloat(item.buy_price || 0);
      const sellPrice = parseFloat(item.sell_price || 0);
      const stockValue = qty * buyPrice;
      const expectedProfit = (sellPrice - buyPrice) * qty;
      const status = qty <= 0 ? 'Out of Stock' : qty <= threshold ? 'Low Stock' : 'Available';

      return {
        id: item.id,
        name: item.name || '',
        category: item.category || '-',
        supplier: item.supplier || '-',
        quantity: qty,
        initialQuantity: initialQty,
        threshold,
        status,
        buyPrice,
        sellPrice,
        stockValue,
        expectedProfit
      };
    });
  }, [inventory]);

  // --- Physical Supplier Rows ---
  const physicalSupplierRows = useMemo(() => {
    return suppliers.map((s) => {
      const histPurchases = parseFloat(s.historical_purchases || 0);
      const histPaid = parseFloat(s.historical_paid || 0);

      const supplierPurchases = transactions.filter(
        (tx) => tx.type === 'purchase' && tx.party === s.name && (tx.status === 'completed' || tx.status === 'pending')
      );
      const supplierPayments = transactions.filter(
        (tx) => tx.type === 'expense' && tx.category === 'Supplier Payment' && tx.party === s.name && tx.status === 'completed'
      );

      const recordedPurchases = supplierPurchases.reduce((sum, tx) => sum + (parseFloat(tx.amount) || 0), 0);
      const totalPurchases = histPurchases + recordedPurchases;
      const paidViaCompleted = supplierPurchases
        .filter((tx) => tx.status === 'completed')
        .reduce((sum, tx) => sum + (parseFloat(tx.amount) || 0), 0);
      const paidViaPartial = supplierPayments.reduce((sum, tx) => sum + (parseFloat(tx.amount) || 0), 0);
      const totalPaid = histPaid + paidViaCompleted + paidViaPartial;
      const balance = totalPurchases - totalPaid;

      const products = [
        ...new Set(
          supplierPurchases
            .map((tx) => (tx.item_id ? invNameById[tx.item_id] || tx.item_name || 'Item' : tx.category))
            .filter(Boolean)
        )
      ].join(', ');

      return {
        id: s.id,
        name: s.name || '',
        contact: s.contact || '-',
        histPurchases,
        histPaid,
        recordedPurchases,
        totalPurchases,
        totalPaid,
        balance,
        products: products || '-'
      };
    });
  }, [suppliers, transactions, invNameById]);

  // --- Physical Transactions (Active vs Archived) ---
  const physicalActiveTransactions = useMemo(() => {
    return transactions
      .filter((tx) => !tx.is_archived && matchesDateRange(tx.date, dateStart, dateEnd))
      .map((tx) => ({
        id: tx.id,
        date: tx.date ? String(tx.date).slice(0, 10) : '',
        type: tx.type || '',
        status: tx.status || 'pending',
        party: tx.party || '-',
        phone: tx.phone || '-',
        address: tx.address || '-',
        category: tx.category || '-',
        itemName: tx.item_id ? invNameById[tx.item_id] || tx.item_name || 'Unknown' : tx.item_name || '-',
        quantity: tx.quantity || 0,
        amount: parseFloat(tx.amount || 0),
        deliveryCompany: tx.delivery_company || '-',
        deliveryCost: parseFloat(tx.delivery_cost || 0),
        packagingCost: parseFloat(tx.packaging_cost || 0),
        bankAccount: tx.bank_account_id ? bankNameById[tx.bank_account_id] || tx.bank_account_id : '-',
        toBankAccount: tx.to_bank_account_id ? bankNameById[tx.to_bank_account_id] || tx.to_bank_account_id : '-',
        isSettled: tx.is_settled ? 'Yes' : 'No',
        notes: tx.notes || ''
      }));
  }, [transactions, dateStart, dateEnd, invNameById, bankNameById]);

  const physicalArchivedTransactions = useMemo(() => {
    return transactions
      .filter((tx) => tx.is_archived && matchesDateRange(tx.date, dateStart, dateEnd))
      .map((tx) => ({
        id: tx.id,
        date: tx.date ? String(tx.date).slice(0, 10) : '',
        type: tx.type || '',
        status: tx.status || 'completed',
        party: tx.party || '-',
        itemName: tx.item_id ? invNameById[tx.item_id] || tx.item_name || 'Unknown' : tx.item_name || '-',
        quantity: tx.quantity || 0,
        amount: parseFloat(tx.amount || 0),
        deliveryCost: parseFloat(tx.delivery_cost || 0),
        packagingCost: parseFloat(tx.packaging_cost || 0),
        bankAccount: tx.bank_account_id ? bankNameById[tx.bank_account_id] || tx.bank_account_id : '-',
        notes: tx.notes || ''
      }));
  }, [transactions, dateStart, dateEnd, invNameById, bankNameById]);

  // --- Digital Stock Rows ---
  const digitalStockRows = useMemo(() => {
    return digitalInventory.map((item) => {
      const qty = parseFloat(item.quantity || 0);
      const buyPrice = parseFloat(item.buy_price || 0);
      const sellPrice = parseFloat(item.sell_price || 0);
      const stockValue = qty * buyPrice;
      const rules = item.credit_rules
        ? Object.entries(item.credit_rules)
            .filter(([, v]) => v !== '' && v !== null && v !== undefined)
            .map(([k, v]) => `${k}m:${v}`)
            .join(', ')
        : '-';
      return {
        id: item.id,
        name: item.name || '',
        category: item.category || '-',
        quantity: qty,
        buyPrice,
        sellPrice,
        stockValue,
        creditRules: rules || '-',
        notes: item.notes || ''
      };
    });
  }, [digitalInventory]);

  // --- Digital Supplier Rows ---
  const digitalSupplierRows = useMemo(() => {
    return digitalSuppliers.map((s) => {
      const totalPurchases = digitalTransactions
        .filter((tx) => tx.type === 'purchase' && tx.digital_supplier_id === s.id)
        .reduce((sum, tx) => sum + parseFloat(tx.amount || 0), 0);
      const totalPaid = digitalTransactions
        .filter((tx) => tx.type === 'supplier_payment' && tx.digital_supplier_id === s.id)
        .reduce((sum, tx) => sum + parseFloat(tx.amount || 0), 0);
      const balance = totalPurchases - totalPaid;

      return {
        id: s.id,
        name: s.name || '',
        contact: s.contact || '-',
        phone: s.phone || '-',
        email: s.email || '-',
        totalPurchases,
        totalPaid,
        balance,
        notes: s.notes || ''
      };
    });
  }, [digitalSuppliers, digitalTransactions]);

  // --- Digital Subscriptions Rows ---
  const subscriptionRows = useMemo(() => {
    return subscriptions
      .filter((sub) => matchesDateRange(sub.start_date || sub.created_at, dateStart, dateEnd))
      .map((sub) => ({
        id: sub.id,
        customerName: sub.customer_name || '',
        customerPhone: sub.customer_phone || '-',
        productName: sub.product_name || digInvNameById[sub.product_id] || '-',
        durationMonths: sub.duration_months || 0,
        startDate: sub.start_date ? String(sub.start_date).slice(0, 10) : '-',
        endDate: sub.end_date ? String(sub.end_date).slice(0, 10) : '-',
        amountPaid: parseFloat(sub.amount_paid || 0),
        status: sub.status || 'completed',
        notes: sub.notes || ''
      }));
  }, [subscriptions, dateStart, dateEnd, digInvNameById]);

  // --- Digital Transactions Rows ---
  const digitalTransactionRows = useMemo(() => {
    return digitalTransactions
      .filter((tx) => matchesDateRange(tx.date, dateStart, dateEnd))
      .map((tx) => ({
        id: tx.id,
        date: tx.date ? String(tx.date).slice(0, 10) : '',
        type: tx.type || '',
        status: tx.status || 'completed',
        itemName: tx.item_name || digInvNameById[tx.digital_product_id] || '-',
        quantity: tx.quantity || 1,
        amount: parseFloat(tx.amount || 0),
        bankAccount: tx.bank_account_id ? bankNameById[tx.bank_account_id] || tx.bank_account_id : '-',
        supplier: tx.digital_supplier_id ? digSupNameById[tx.digital_supplier_id] || '-' : '-',
        notes: tx.notes || ''
      }));
  }, [digitalTransactions, dateStart, dateEnd, digInvNameById, bankNameById, digSupNameById]);

  // --- Summary Snapshot KPIs ---
  const summary = useMemo(() => {
    const physicalBankTotal = treasuryRows
      .filter((r) => r.mode === 'Physical')
      .reduce((sum, r) => sum + r.currentBalance, 0);
    const digitalBankTotal = treasuryRows
      .filter((r) => r.mode === 'Digital')
      .reduce((sum, r) => sum + r.currentBalance, 0);
    const combinedBankTotal = physicalBankTotal + digitalBankTotal;

    const physicalStockValue = physicalStockRows.reduce((sum, r) => sum + r.stockValue, 0);
    const physicalStockUnits = physicalStockRows.reduce((sum, r) => sum + r.quantity, 0);
    const digitalStockValue = digitalStockRows.reduce((sum, r) => sum + r.stockValue, 0);
    const digitalCreditsTotal = digitalStockRows.reduce((sum, r) => sum + r.quantity, 0);

    const physicalSupplierDebt = physicalSupplierRows.reduce((sum, r) => sum + (r.balance > 0 ? r.balance : 0), 0);
    const digitalSupplierDebt = digitalSupplierRows.reduce((sum, r) => sum + (r.balance > 0 ? r.balance : 0), 0);

    const physIncome = transactions
      .filter((tx) => tx.type === 'sale' && tx.status === 'completed' && matchesDateRange(tx.date, dateStart, dateEnd))
      .reduce((sum, tx) => sum + Math.abs(parseFloat(tx.amount || 0)), 0);
    const physPendingSales = transactions
      .filter((tx) => tx.type === 'sale' && tx.status === 'pending' && matchesDateRange(tx.date, dateStart, dateEnd))
      .reduce((sum, tx) => sum + Math.abs(parseFloat(tx.amount || 0)), 0);
    const physExpenses = transactions
      .filter((tx) => matchesDateRange(tx.date, dateStart, dateEnd))
      .reduce((sum, tx) => {
        if ((tx.type === 'expense' || tx.type === 'purchase') && tx.status === 'completed') {
          return sum + Math.abs(parseFloat(tx.amount || 0));
        }
        if (tx.type === 'sale' && tx.status === 'completed') {
          return sum + parseFloat(tx.delivery_cost || 0) + parseFloat(tx.packaging_cost || 0);
        }
        if (tx.type === 'sale' && tx.status === 'refused') {
          return sum + parseFloat(tx.packaging_cost || 0);
        }
        return sum;
      }, 0);

    const digIncome = digitalTransactions
      .filter((tx) => (tx.type === 'sale' || tx.type === 'other_revenue') && tx.status !== 'pending' && matchesDateRange(tx.date, dateStart, dateEnd))
      .reduce((sum, tx) => sum + Math.abs(parseFloat(tx.amount || 0)), 0);
    const digExpenses = digitalTransactions
      .filter((tx) => (tx.type === 'expense' || tx.type === 'purchase') && matchesDateRange(tx.date, dateStart, dateEnd))
      .reduce((sum, tx) => sum + Math.abs(parseFloat(tx.amount || 0)), 0);

    const activeSubsCount = subscriptions.filter((s) => s.status === 'active' || s.status === 'completed').length;

    return {
      physicalBankTotal,
      digitalBankTotal,
      combinedBankTotal,
      physicalStockValue,
      physicalStockUnits,
      digitalStockValue,
      digitalCreditsTotal,
      physicalSupplierDebt,
      digitalSupplierDebt,
      totalSupplierDebt: physicalSupplierDebt + digitalSupplierDebt,
      physIncome,
      physPendingSales,
      physExpenses,
      digIncome,
      digExpenses,
      activeSubsCount
    };
  }, [
    treasuryRows,
    physicalStockRows,
    digitalStockRows,
    physicalSupplierRows,
    digitalSupplierRows,
    transactions,
    digitalTransactions,
    subscriptions,
    dateStart,
    dateEnd
  ]);

  // --- Refresh snapshot timestamp ---
  const refreshTimestamp = () => setSnapshotTime(new Date());

  // --- Export All Data to Organised Multi-Sheet XLSX ---
  const handleDownloadXLSX = () => {
    const now = new Date();
    setSnapshotTime(now);
    const stamp = formatDateTime(now);
    const dateSlug = now.toISOString().split('T')[0];
    const wb = XLSX.utils.book_new();

    const appendSheet = (name, rows) => {
      const safeRows = rows.length > 0 ? rows : [{ Info: 'No records available' }];
      const ws = XLSX.utils.json_to_sheet(safeRows);
      ws['!cols'] = autoFitColumns(safeRows);
      XLSX.utils.book_append_sheet(wb, ws, makeSheetName(name));
    };

    if (isSectionEnabled('summary')) {
      const summaryRows = [
        { Section: 'Metadata', Metric: 'Snapshot Timestamp', Value: stamp, Details: `Scope: ${scope.toUpperCase()}` },
        { Section: 'Metadata', Metric: 'Date Range Filter', Value: dateStart || dateEnd ? `${dateStart || '...'} to ${dateEnd || '...'}` : 'All Time', Details: 'Applies to transactions & subscriptions' },
        { Section: 'Treasury (At This Moment)', Metric: 'Combined Treasury & Banks', Value: summary.combinedBankTotal, Details: `${treasuryRows.length} accounts total` },
        ...(scope !== 'digital'
          ? [
              { Section: 'Treasury (At This Moment)', Metric: 'Physical Treasury Balance', Value: summary.physicalBankTotal, Details: `${treasuryRows.filter((r) => r.mode === 'Physical').length} physical accounts` },
              { Section: 'Physical ERP', Metric: 'Physical Stock Value (Cost)', Value: summary.physicalStockValue, Details: `${physicalStockRows.length} SKUs / ${summary.physicalStockUnits} units` },
              { Section: 'Physical ERP', Metric: 'Physical Supplier Debts Owed', Value: summary.physicalSupplierDebt, Details: `${physicalSupplierRows.length} suppliers` },
              { Section: 'Physical ERP', Metric: 'Physical Completed Sales', Value: summary.physIncome, Details: `${physicalActiveTransactions.length} active + ${physicalArchivedTransactions.length} archived tx` },
              { Section: 'Physical ERP', Metric: 'Physical Pending Collection', Value: summary.physPendingSales, Details: 'Pending sales orders' },
              { Section: 'Physical ERP', Metric: 'Physical Total Outflows (Exp+Purch+Del/Pkg)', Value: summary.physExpenses, Details: 'Cash basis within range' }
            ]
          : []),
        ...(scope !== 'physical'
          ? [
              { Section: 'Treasury (At This Moment)', Metric: 'Digital Treasury Balance', Value: summary.digitalBankTotal, Details: `${treasuryRows.filter((r) => r.mode === 'Digital').length} digital accounts` },
              { Section: 'Digital ERP', Metric: 'Digital Stock Value (Cost)', Value: summary.digitalStockValue, Details: `${digitalStockRows.length} products / ${summary.digitalCreditsTotal} credits` },
              { Section: 'Digital ERP', Metric: 'Digital Supplier Debts Owed', Value: summary.digitalSupplierDebt, Details: `${digitalSupplierRows.length} panels/suppliers` },
              { Section: 'Digital ERP', Metric: 'Digital Revenue', Value: summary.digIncome, Details: `${digitalTransactionRows.length} transactions` },
              { Section: 'Digital ERP', Metric: 'Digital Expenses & Purchases', Value: summary.digExpenses, Details: 'Within range' },
              { Section: 'Digital ERP', Metric: 'Active Subscriptions', Value: summary.activeSubsCount, Details: `${subscriptionRows.length} total subscriptions` }
            ]
          : [])
      ];
      appendSheet('Summary_Snapshot', summaryRows);
    }

    if (isSectionEnabled('treasury')) {
      const rows = treasuryRows.map((r) => ({
        'Account Name': r.name,
        Mode: r.mode,
        Type: r.type,
        'Initial Balance (MAD)': r.initialBalance,
        'Total Inflows (MAD)': r.inflows,
        'Total Outflows (MAD)': r.outflows,
        'Current Balance (MAD)': r.currentBalance
      }));
      if (rows.length > 0) {
        rows.push({
          'Account Name': 'TOTAL',
          Mode: scope.toUpperCase(),
          Type: `${rows.length} accounts`,
          'Initial Balance (MAD)': rows.reduce((s, r) => s + r['Initial Balance (MAD)'], 0),
          'Total Inflows (MAD)': rows.reduce((s, r) => s + r['Total Inflows (MAD)'], 0),
          'Total Outflows (MAD)': rows.reduce((s, r) => s + r['Total Outflows (MAD)'], 0),
          'Current Balance (MAD)': rows.reduce((s, r) => s + r['Current Balance (MAD)'], 0)
        });
      }
      appendSheet('Treasury_Banks', rows);
    }

    if (isSectionEnabled('physical_stock')) {
      const rows = physicalStockRows.map((r) => ({
        'Item Name': r.name,
        Category: r.category,
        Supplier: r.supplier,
        'Current Qty': r.quantity,
        'Initial Qty': r.initialQuantity,
        'Low Stock Threshold': r.threshold,
        Status: r.status,
        'Buy Price (MAD)': r.buyPrice,
        'Sell Price (MAD)': r.sellPrice,
        'Stock Value (MAD)': r.stockValue,
        'Expected Profit (MAD)': r.expectedProfit
      }));
      if (rows.length > 0) {
        rows.push({
          'Item Name': 'TOTAL',
          Category: '',
          Supplier: '',
          'Current Qty': rows.reduce((s, r) => s + r['Current Qty'], 0),
          'Initial Qty': rows.reduce((s, r) => s + r['Initial Qty'], 0),
          'Low Stock Threshold': '',
          Status: `${rows.length} items`,
          'Buy Price (MAD)': '',
          'Sell Price (MAD)': '',
          'Stock Value (MAD)': rows.reduce((s, r) => s + r['Stock Value (MAD)'], 0),
          'Expected Profit (MAD)': rows.reduce((s, r) => s + r['Expected Profit (MAD)'], 0)
        });
      }
      appendSheet('Physical_Stock', rows);
    }

    if (isSectionEnabled('physical_suppliers')) {
      const rows = physicalSupplierRows.map((r) => ({
        Supplier: r.name,
        Contact: r.contact,
        'Historical Purchases (MAD)': r.histPurchases,
        'Historical Paid (MAD)': r.histPaid,
        'Recorded Purchases (MAD)': r.recordedPurchases,
        'Total Purchases (MAD)': r.totalPurchases,
        'Total Paid (MAD)': r.totalPaid,
        'Balance Owed (MAD)': r.balance,
        'Products Supplied': r.products
      }));
      if (rows.length > 0) {
        rows.push({
          Supplier: 'TOTAL',
          Contact: '',
          'Historical Purchases (MAD)': rows.reduce((s, r) => s + r['Historical Purchases (MAD)'], 0),
          'Historical Paid (MAD)': rows.reduce((s, r) => s + r['Historical Paid (MAD)'], 0),
          'Recorded Purchases (MAD)': rows.reduce((s, r) => s + r['Recorded Purchases (MAD)'], 0),
          'Total Purchases (MAD)': rows.reduce((s, r) => s + r['Total Purchases (MAD)'], 0),
          'Total Paid (MAD)': rows.reduce((s, r) => s + r['Total Paid (MAD)'], 0),
          'Balance Owed (MAD)': rows.reduce((s, r) => s + r['Balance Owed (MAD)'], 0),
          'Products Supplied': ''
        });
      }
      appendSheet('Physical_Suppliers', rows);
    }

    if (isSectionEnabled('physical_transactions')) {
      const rows = physicalActiveTransactions.map((r) => ({
        Date: r.date,
        Type: r.type,
        Status: r.status,
        'Client / Supplier': r.party,
        Phone: r.phone,
        Address: r.address,
        Category: r.category,
        Item: r.itemName,
        Qty: r.quantity,
        'Amount (MAD)': r.amount,
        'Delivery Company': r.deliveryCompany,
        'Delivery Cost (MAD)': r.deliveryCost,
        'Packaging Cost (MAD)': r.packagingCost,
        'Bank Account': r.bankAccount,
        'To Bank (Transfer)': r.toBankAccount,
        Settled: r.isSettled,
        Notes: r.notes
      }));
      appendSheet('Physical_Transactions', rows);
    }

    if (isSectionEnabled('archived_transactions')) {
      const rows = physicalArchivedTransactions.map((r) => ({
        Date: r.date,
        Type: r.type,
        Status: r.status,
        'Client / Supplier': r.party,
        Item: r.itemName,
        Qty: r.quantity,
        'Amount (MAD)': r.amount,
        'Delivery Cost (MAD)': r.deliveryCost,
        'Packaging Cost (MAD)': r.packagingCost,
        'Bank Account': r.bankAccount,
        Notes: r.notes
      }));
      appendSheet('Archived_Transactions', rows);
    }

    if (isSectionEnabled('digital_stock')) {
      const rows = digitalStockRows.map((r) => ({
        'Product Name': r.name,
        Category: r.category,
        'Credits / Qty': r.quantity,
        'Buy Price / Credit (MAD)': r.buyPrice,
        'Sell Price (MAD)': r.sellPrice,
        'Stock Value (MAD)': r.stockValue,
        'Credit Rules': r.creditRules,
        Notes: r.notes
      }));
      if (rows.length > 0) {
        rows.push({
          'Product Name': 'TOTAL',
          Category: '',
          'Credits / Qty': rows.reduce((s, r) => s + r['Credits / Qty'], 0),
          'Buy Price / Credit (MAD)': '',
          'Sell Price (MAD)': '',
          'Stock Value (MAD)': rows.reduce((s, r) => s + r['Stock Value (MAD)'], 0),
          'Credit Rules': '',
          Notes: ''
        });
      }
      appendSheet('Digital_Stock', rows);
    }

    if (isSectionEnabled('digital_suppliers')) {
      const rows = digitalSupplierRows.map((r) => ({
        'Supplier / Panel': r.name,
        Contact: r.contact,
        Phone: r.phone,
        Email: r.email,
        'Total Purchases (MAD)': r.totalPurchases,
        'Total Paid (MAD)': r.totalPaid,
        'Balance Owed (MAD)': r.balance,
        Notes: r.notes
      }));
      if (rows.length > 0) {
        rows.push({
          'Supplier / Panel': 'TOTAL',
          Contact: '',
          Phone: '',
          Email: '',
          'Total Purchases (MAD)': rows.reduce((s, r) => s + r['Total Purchases (MAD)'], 0),
          'Total Paid (MAD)': rows.reduce((s, r) => s + r['Total Paid (MAD)'], 0),
          'Balance Owed (MAD)': rows.reduce((s, r) => s + r['Balance Owed (MAD)'], 0),
          Notes: ''
        });
      }
      appendSheet('Digital_Suppliers', rows);
    }

    if (isSectionEnabled('digital_subscriptions')) {
      const rows = subscriptionRows.map((r) => ({
        Customer: r.customerName,
        Phone: r.customerPhone,
        Product: r.productName,
        'Duration (Months)': r.durationMonths,
        'Start Date': r.startDate,
        'End Date': r.endDate,
        'Amount Paid (MAD)': r.amountPaid,
        Status: r.status,
        Notes: r.notes
      }));
      appendSheet('Digital_Subscriptions', rows);
    }

    if (isSectionEnabled('digital_transactions')) {
      const rows = digitalTransactionRows.map((r) => ({
        Date: r.date,
        Type: r.type,
        Status: r.status,
        'Item / Description': r.itemName,
        Quantity: r.quantity,
        'Amount (MAD)': r.amount,
        'Bank Account': r.bankAccount,
        Supplier: r.supplier,
        Notes: r.notes
      }));
      appendSheet('Digital_Transactions', rows);
    }

    if (isSectionEnabled('configs')) {
      const configRows = [];
      deliveryConfig.forEach((company) => {
        if (company.rates && company.rates.length > 0) {
          company.rates.forEach((rate) => {
            configRows.push({
              Category: 'Delivery Rate',
              Name: company.name,
              City: rate.city,
              'Cost (MAD)': parseFloat(rate.cost || 0)
            });
          });
        } else {
          configRows.push({
            Category: 'Delivery Company',
            Name: company.name,
            City: '-',
            'Cost (MAD)': 0
          });
        }
      });
      packagingConfig.forEach((pkg) => {
        configRows.push({
          Category: 'Packaging',
          Name: pkg.name,
          City: '-',
          'Cost (MAD)': parseFloat(pkg.cost || 0)
        });
      });
      appendSheet('Delivery_Packaging', configRows);
    }

    if (wb.SheetNames.length === 0) {
      alert('Please select at least one section to export.');
      return;
    }

    XLSX.writeFile(wb, `Mabox_All_Data_${dateSlug}.xlsx`);
  };

  // --- Export All Data to Organised Multi-Section PDF ---
  const handleDownloadPDF = () => {
    const now = new Date();
    setSnapshotTime(now);
    const stamp = formatDateTime(now);
    const dateSlug = now.toISOString().split('T')[0];

    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    let currentY = 40;
    let sectionsRendered = 0;

    // Top Document Header
    doc.setFillColor(30, 58, 138); // Deep blue banner
    doc.rect(32, 24, pageWidth - 64, 54, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(18);
    doc.setFont('helvetica', 'bold');
    doc.text('Mabox.ma — Complete Business Data Export', 46, 48);
    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'normal');
    const filterInfo = `Snapshot at: ${stamp}   |   Scope: ${scope.toUpperCase()}   |   Date Filter: ${
      dateStart || dateEnd ? `${dateStart || '...'} to ${dateEnd || '...'}` : 'All Time'
    }`;
    doc.text(filterInfo, 46, 66);
    currentY = 96;

    const addSectionHeader = (title, rgb = [37, 99, 235]) => {
      if (currentY > doc.internal.pageSize.getHeight() - 110) {
        doc.addPage();
        currentY = 40;
      }
      doc.setFillColor(rgb[0], rgb[1], rgb[2]);
      doc.rect(32, currentY, 4, 16, 'F');
      doc.setTextColor(17, 24, 39);
      doc.setFontSize(12);
      doc.setFont('helvetica', 'bold');
      doc.text(title, 42, currentY + 12);
      currentY += 22;
      sectionsRendered += 1;
    };

    const renderTable = ({ head, body, foot, headerColor = [30, 64, 175], columnStyles = {} }) => {
      autoTable(doc, {
        startY: currentY,
        head: [head],
        body: body.length > 0 ? body : [[{ content: 'No records available', colSpan: head.length, styles: { halign: 'center', textColor: 130 } }]],
        foot: foot ? [foot] : undefined,
        margin: { left: 32, right: 32, bottom: 38 },
        styles: { fontSize: 7.8, cellPadding: 4, overflow: 'linebreak', textColor: [31, 41, 55] },
        headStyles: { fillColor: headerColor, textColor: 255, fontStyle: 'bold', fontSize: 8 },
        footStyles: { fillColor: [243, 244, 246], textColor: [17, 24, 39], fontStyle: 'bold', fontSize: 8 },
        alternateRowStyles: { fillColor: [249, 250, 251] },
        columnStyles,
        showHead: 'everyPage',
        showFoot: 'lastPage'
      });
      currentY = (doc.lastAutoTable?.finalY || currentY) + 20;
    };

    // 1. Summary Snapshot
    if (isSectionEnabled('summary')) {
      addSectionHeader('1. Executive Summary (Snapshot at this moment)', [30, 58, 138]);
      const summaryBody = [
        ['Combined Treasury & Banks Balance', formatCurrency(summary.combinedBankTotal), `${treasuryRows.length} active accounts`],
        ...(scope !== 'digital'
          ? [
              ['Physical Treasury Balance', formatCurrency(summary.physicalBankTotal), `${treasuryRows.filter((r) => r.mode === 'Physical').length} accounts`],
              ['Physical Stock Value (Cost)', formatCurrency(summary.physicalStockValue), `${physicalStockRows.length} SKUs (${summary.physicalStockUnits} units)`],
              ['Physical Supplier Debts Owed', formatCurrency(summary.physicalSupplierDebt), `${physicalSupplierRows.length} suppliers`],
              ['Physical Completed Sales', formatCurrency(summary.physIncome), `${physicalActiveTransactions.length} active + ${physicalArchivedTransactions.length} archived tx`],
              ['Physical Pending Collection', formatCurrency(summary.physPendingSales), 'Pending deliveries']
            ]
          : []),
        ...(scope !== 'physical'
          ? [
              ['Digital Treasury Balance', formatCurrency(summary.digitalBankTotal), `${treasuryRows.filter((r) => r.mode === 'Digital').length} accounts`],
              ['Digital Stock Value (Cost)', formatCurrency(summary.digitalStockValue), `${digitalStockRows.length} products (${summary.digitalCreditsTotal} credits)`],
              ['Digital Supplier Debts Owed', formatCurrency(summary.digitalSupplierDebt), `${digitalSupplierRows.length} panels/suppliers`],
              ['Digital Revenue', formatCurrency(summary.digIncome), `${digitalTransactionRows.length} digital transactions`],
              ['Active Digital Subscriptions', String(summary.activeSubsCount), `${subscriptionRows.length} total subscriptions`]
            ]
          : [])
      ];
      renderTable({
        head: ['Metric', 'Value (MAD / Count)', 'Details'],
        body: summaryBody,
        headerColor: [30, 58, 138],
        columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } }
      });
    }

    // 2. Treasury & Banks
    if (isSectionEnabled('treasury')) {
      addSectionHeader('2. Treasury & Bank Accounts (Balances at this moment)', [5, 150, 105]);
      renderTable({
        head: ['Account Name', 'Mode', 'Type', 'Initial Balance', 'Total Inflows', 'Total Outflows', 'Current Balance'],
        body: treasuryRows.map((r) => [
          safeText(r.name),
          r.mode,
          r.type.toUpperCase(),
          formatCurrency(r.initialBalance),
          formatCurrency(r.inflows),
          formatCurrency(r.outflows),
          formatCurrency(r.currentBalance)
        ]),
        foot:
          treasuryRows.length > 0
            ? [
                'TOTAL TREASURY',
                scope.toUpperCase(),
                `${treasuryRows.length} accs`,
                formatCurrency(treasuryRows.reduce((s, r) => s + r.initialBalance, 0)),
                formatCurrency(treasuryRows.reduce((s, r) => s + r.inflows, 0)),
                formatCurrency(treasuryRows.reduce((s, r) => s + r.outflows, 0)),
                formatCurrency(treasuryRows.reduce((s, r) => s + r.currentBalance, 0))
              ]
            : null,
        headerColor: [5, 150, 105],
        columnStyles: {
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'right', fontStyle: 'bold' }
        }
      });
    }

    // 3. Physical Stock
    if (isSectionEnabled('physical_stock')) {
      addSectionHeader('3. Physical Stock / Inventory', [37, 99, 235]);
      renderTable({
        head: ['Item', 'Category', 'Supplier', 'Qty', 'Status', 'Buy Price', 'Sell Price', 'Stock Value', 'Exp. Profit'],
        body: physicalStockRows.map((r) => [
          safeText(r.name),
          safeText(r.category),
          safeText(r.supplier),
          String(r.quantity),
          r.status,
          formatCurrency(r.buyPrice),
          formatCurrency(r.sellPrice),
          formatCurrency(r.stockValue),
          formatCurrency(r.expectedProfit)
        ]),
        foot:
          physicalStockRows.length > 0
            ? [
                'TOTAL STOCK',
                '',
                `${physicalStockRows.length} SKUs`,
                String(physicalStockRows.reduce((s, r) => s + r.quantity, 0)),
                '',
                '',
                '',
                formatCurrency(physicalStockRows.reduce((s, r) => s + r.stockValue, 0)),
                formatCurrency(physicalStockRows.reduce((s, r) => s + r.expectedProfit, 0))
              ]
            : null,
        headerColor: [37, 99, 235],
        columnStyles: {
          3: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'right' },
          7: { halign: 'right', fontStyle: 'bold' },
          8: { halign: 'right' }
        }
      });
    }

    // 4. Physical Suppliers
    if (isSectionEnabled('physical_suppliers')) {
      addSectionHeader('4. Physical Suppliers & Balances Owed', [217, 119, 6]);
      renderTable({
        head: ['Supplier', 'Contact', 'Hist. Purchases', 'Total Purchases', 'Total Paid', 'Balance Owed', 'Products'],
        body: physicalSupplierRows.map((r) => [
          safeText(r.name),
          safeText(r.contact),
          formatCurrency(r.histPurchases),
          formatCurrency(r.totalPurchases),
          formatCurrency(r.totalPaid),
          formatCurrency(r.balance),
          safeText(r.products)
        ]),
        foot:
          physicalSupplierRows.length > 0
            ? [
                'TOTAL SUPPLIERS',
                `${physicalSupplierRows.length}`,
                formatCurrency(physicalSupplierRows.reduce((s, r) => s + r.histPurchases, 0)),
                formatCurrency(physicalSupplierRows.reduce((s, r) => s + r.totalPurchases, 0)),
                formatCurrency(physicalSupplierRows.reduce((s, r) => s + r.totalPaid, 0)),
                formatCurrency(physicalSupplierRows.reduce((s, r) => s + r.balance, 0)),
                ''
              ]
            : null,
        headerColor: [217, 119, 6],
        columnStyles: {
          2: { halign: 'right' },
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right', fontStyle: 'bold' }
        }
      });
    }

    // 5. Physical Transactions (Active)
    if (isSectionEnabled('physical_transactions')) {
      addSectionHeader(`5. Physical Transactions — Active (${physicalActiveTransactions.length})`, [30, 64, 175]);
      renderTable({
        head: ['Date', 'Type', 'Status', 'Client / Party', 'Item', 'Qty', 'Amount', 'Deliv+Pkg', 'Bank Account', 'Notes'],
        body: physicalActiveTransactions.map((r) => [
          r.date,
          r.type,
          r.status,
          safeText(r.party),
          safeText(r.itemName),
          String(r.quantity || '-'),
          formatCurrency(r.amount),
          formatCurrency(r.deliveryCost + r.packagingCost),
          safeText(r.bankAccount),
          safeText(r.notes).slice(0, 60)
        ]),
        foot:
          physicalActiveTransactions.length > 0
            ? [
                'TOTAL',
                '',
                `${physicalActiveTransactions.length} tx`,
                '',
                '',
                '',
                formatCurrency(physicalActiveTransactions.reduce((s, r) => s + r.amount, 0)),
                formatCurrency(physicalActiveTransactions.reduce((s, r) => s + r.deliveryCost + r.packagingCost, 0)),
                '',
                ''
              ]
            : null,
        headerColor: [30, 64, 175],
        columnStyles: {
          5: { halign: 'right' },
          6: { halign: 'right', fontStyle: 'bold' },
          7: { halign: 'right' }
        }
      });
    }

    // 6. Archived Physical Transactions
    if (isSectionEnabled('archived_transactions')) {
      addSectionHeader(`6. Archived Physical Transactions (${physicalArchivedTransactions.length})`, [75, 85, 99]);
      renderTable({
        head: ['Date', 'Type', 'Status', 'Client / Party', 'Item', 'Qty', 'Amount', 'Bank Account', 'Notes'],
        body: physicalArchivedTransactions.map((r) => [
          r.date,
          r.type,
          r.status,
          safeText(r.party),
          safeText(r.itemName),
          String(r.quantity || '-'),
          formatCurrency(r.amount),
          safeText(r.bankAccount),
          safeText(r.notes).slice(0, 60)
        ]),
        headerColor: [75, 85, 99],
        columnStyles: {
          5: { halign: 'right' },
          6: { halign: 'right', fontStyle: 'bold' }
        }
      });
    }

    // 7. Digital Stock
    if (isSectionEnabled('digital_stock')) {
      addSectionHeader(`7. Digital Stock / Products (${digitalStockRows.length})`, [124, 58, 237]);
      renderTable({
        head: ['Product', 'Category', 'Credits / Qty', 'Buy Price', 'Sell Price', 'Stock Value', 'Credit Rules'],
        body: digitalStockRows.map((r) => [
          safeText(r.name),
          safeText(r.category),
          String(r.quantity),
          formatCurrency(r.buyPrice),
          formatCurrency(r.sellPrice),
          formatCurrency(r.stockValue),
          safeText(r.creditRules)
        ]),
        foot:
          digitalStockRows.length > 0
            ? [
                'TOTAL DIGITAL STOCK',
                '',
                String(digitalStockRows.reduce((s, r) => s + r.quantity, 0)),
                '',
                '',
                formatCurrency(digitalStockRows.reduce((s, r) => s + r.stockValue, 0)),
                ''
              ]
            : null,
        headerColor: [124, 58, 237],
        columnStyles: {
          2: { halign: 'right' },
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right', fontStyle: 'bold' }
        }
      });
    }

    // 8. Digital Suppliers
    if (isSectionEnabled('digital_suppliers')) {
      addSectionHeader(`8. Digital Suppliers / Panels (${digitalSupplierRows.length})`, [147, 51, 234]);
      renderTable({
        head: ['Supplier / Panel', 'Contact', 'Phone', 'Email', 'Total Purchases', 'Total Paid', 'Balance Owed'],
        body: digitalSupplierRows.map((r) => [
          safeText(r.name),
          safeText(r.contact),
          safeText(r.phone),
          safeText(r.email),
          formatCurrency(r.totalPurchases),
          formatCurrency(r.totalPaid),
          formatCurrency(r.balance)
        ]),
        foot:
          digitalSupplierRows.length > 0
            ? [
                'TOTAL DIGITAL SUPPLIERS',
                `${digitalSupplierRows.length}`,
                '',
                '',
                formatCurrency(digitalSupplierRows.reduce((s, r) => s + r.totalPurchases, 0)),
                formatCurrency(digitalSupplierRows.reduce((s, r) => s + r.totalPaid, 0)),
                formatCurrency(digitalSupplierRows.reduce((s, r) => s + r.balance, 0))
              ]
            : null,
        headerColor: [147, 51, 234],
        columnStyles: {
          4: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'right', fontStyle: 'bold' }
        }
      });
    }

    // 9. Digital Subscriptions
    if (isSectionEnabled('digital_subscriptions')) {
      addSectionHeader(`9. Digital Subscriptions (${subscriptionRows.length})`, [109, 40, 217]);
      renderTable({
        head: ['Customer', 'Phone', 'Product', 'Months', 'Start Date', 'End Date', 'Amount Paid', 'Status'],
        body: subscriptionRows.map((r) => [
          safeText(r.customerName),
          safeText(r.customerPhone),
          safeText(r.productName),
          String(r.durationMonths),
          r.startDate,
          r.endDate,
          formatCurrency(r.amountPaid),
          r.status
        ]),
        foot:
          subscriptionRows.length > 0
            ? [
                'TOTAL SUBSCRIPTIONS',
                `${subscriptionRows.length}`,
                '',
                '',
                '',
                '',
                formatCurrency(subscriptionRows.reduce((s, r) => s + r.amountPaid, 0)),
                ''
              ]
            : null,
        headerColor: [109, 40, 217],
        columnStyles: {
          3: { halign: 'right' },
          6: { halign: 'right', fontStyle: 'bold' }
        }
      });
    }

    // 10. Digital Transactions
    if (isSectionEnabled('digital_transactions')) {
      addSectionHeader(`10. Digital Transactions (${digitalTransactionRows.length})`, [88, 28, 135]);
      renderTable({
        head: ['Date', 'Type', 'Status', 'Item / Description', 'Qty', 'Amount', 'Bank Account', 'Supplier', 'Notes'],
        body: digitalTransactionRows.map((r) => [
          r.date,
          r.type,
          r.status,
          safeText(r.itemName),
          String(r.quantity),
          formatCurrency(r.amount),
          safeText(r.bankAccount),
          safeText(r.supplier),
          safeText(r.notes).slice(0, 50)
        ]),
        foot:
          digitalTransactionRows.length > 0
            ? [
                'TOTAL',
                '',
                `${digitalTransactionRows.length} tx`,
                '',
                '',
                formatCurrency(digitalTransactionRows.reduce((s, r) => s + r.amount, 0)),
                '',
                '',
                ''
              ]
            : null,
        headerColor: [88, 28, 135],
        columnStyles: {
          4: { halign: 'right' },
          5: { halign: 'right', fontStyle: 'bold' }
        }
      });
    }

    // 11. Delivery & Packaging Config
    if (isSectionEnabled('configs')) {
      const cfgRows = [];
      deliveryConfig.forEach((c) => {
        if (c.rates && c.rates.length > 0) {
          c.rates.forEach((r) => cfgRows.push(['Delivery Rate', c.name, r.city, formatCurrency(r.cost)]));
        } else {
          cfgRows.push(['Delivery Company', c.name, '-', formatCurrency(0)]);
        }
      });
      packagingConfig.forEach((p) => cfgRows.push(['Packaging', p.name, '-', formatCurrency(p.cost)]));

      addSectionHeader(`11. Delivery & Packaging Configuration (${cfgRows.length})`, [55, 65, 81]);
      renderTable({
        head: ['Category', 'Company / Option', 'City', 'Cost'],
        body: cfgRows,
        headerColor: [55, 65, 81],
        columnStyles: { 3: { halign: 'right', fontStyle: 'bold' } }
      });
    }

    if (sectionsRendered === 0) {
      alert('Please select at least one section to export.');
      return;
    }

    // Add page numbers & footer on every page
    const totalPages = doc.internal.getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
      doc.setPage(i);
      const pageHeight = doc.internal.pageSize.getHeight();
      doc.setFontSize(8);
      doc.setTextColor(120);
      doc.text(`Mabox.ma — All Data Export | Snapshot: ${stamp}`, 32, pageHeight - 16);
      doc.text(`Page ${i} / ${totalPages}`, pageWidth - 32, pageHeight - 16, { align: 'right' });
    }

    doc.save(`Mabox_All_Data_${dateSlug}.pdf`);
  };

  // --- Preview Tabs Config ---
  const previewTabs = [
    { id: 'treasury', label: `Treasury & Banks (${treasuryRows.length})`, icon: Landmark, visible: isSectionEnabled('treasury') },
    { id: 'physical_stock', label: `Physical Stock (${physicalStockRows.length})`, icon: Package, visible: isSectionEnabled('physical_stock') },
    { id: 'physical_suppliers', label: `Physical Suppliers (${physicalSupplierRows.length})`, icon: Truck, visible: isSectionEnabled('physical_suppliers') },
    { id: 'physical_transactions', label: `Physical Tx (${physicalActiveTransactions.length})`, icon: ArrowRightLeft, visible: isSectionEnabled('physical_transactions') },
    { id: 'archived_transactions', label: `Archived Tx (${physicalArchivedTransactions.length})`, icon: Archive, visible: isSectionEnabled('archived_transactions') },
    { id: 'digital_stock', label: `Digital Stock (${digitalStockRows.length})`, icon: MonitorSmartphone, visible: isSectionEnabled('digital_stock') },
    { id: 'digital_suppliers', label: `Digital Suppliers (${digitalSupplierRows.length})`, icon: Truck, visible: isSectionEnabled('digital_suppliers') },
    { id: 'digital_subscriptions', label: `Subscriptions (${subscriptionRows.length})`, icon: Users, visible: isSectionEnabled('digital_subscriptions') },
    { id: 'digital_transactions', label: `Digital Tx (${digitalTransactionRows.length})`, icon: ArrowRightLeft, visible: isSectionEnabled('digital_transactions') },
    { id: 'configs', label: `Delivery & Packaging`, icon: Settings, visible: isSectionEnabled('configs') }
  ].filter((tab) => tab.visible);

  const effectiveTab = previewTabs.some((tab) => tab.id === activePreviewTab)
    ? activePreviewTab
    : previewTabs[0]?.id || 'treasury';

  return (
    <div className="space-y-6">
      {/* Hero / Action Header */}
      <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-100 flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 print:hidden">
        <div className="flex items-start space-x-4">
          <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl">
            <Database size={30} />
          </div>
          <div>
            <h3 className="text-2xl font-bold text-gray-900">All Data — Complete Export</h3>
            <p className="text-sm text-gray-500 mt-0.5">
              Organised snapshot of all Transactions, Stock, Suppliers, Treasury & Banks, and Subscriptions at this moment.
            </p>
            <div className="flex items-center gap-2 mt-2 text-xs text-gray-500">
              <Clock size={14} className="text-indigo-500" />
              <span>Snapshot at this moment: <strong className="text-gray-700">{formatDateTime(snapshotTime)}</strong></span>
              <button
                onClick={refreshTimestamp}
                className="text-indigo-600 hover:underline font-medium ml-1"
              >
                Refresh time
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto">
          <button
            onClick={handleDownloadXLSX}
            className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg shadow-sm transition-colors"
          >
            <FileSpreadsheet size={18} />
            <span>Download XLSX</span>
          </button>
          <button
            onClick={handleDownloadPDF}
            className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-semibold rounded-lg shadow-sm transition-colors"
          >
            <FileText size={18} />
            <span>Download PDF</span>
          </button>
          <button
            onClick={handlePrint}
            className="flex items-center justify-center gap-2 px-4 py-2.5 bg-gray-800 hover:bg-gray-900 text-white font-medium rounded-lg shadow-sm transition-colors"
            title="Print / Browser Save as PDF"
          >
            <Printer size={18} />
            <span className="hidden sm:inline">Print</span>
          </button>
        </div>
      </div>

      {/* Filters & Section Selection */}
      <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 space-y-4 print:hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          {/* Scope Selector */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold uppercase text-gray-500 mr-1">Scope:</span>
            {[
              { id: 'all', label: 'All (Physical + Digital)' },
              { id: 'physical', label: 'Physical ERP Only' },
              { id: 'digital', label: 'Digital ERP Only' }
            ].map((opt) => (
              <button
                key={opt.id}
                onClick={() => setScope(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  scope === opt.id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Date Range Filter for Transactions */}
          <div className="flex items-center gap-2 flex-wrap">
            <Calendar size={16} className="text-gray-400" />
            <span className="text-xs font-medium text-gray-500">Tx Period:</span>
            <input
              type="date"
              value={dateStart}
              onChange={(e) => setDateStart(e.target.value)}
              className="border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm text-gray-700"
            />
            <span className="text-gray-400 text-xs">to</span>
            <input
              type="date"
              value={dateEnd}
              onChange={(e) => setDateEnd(e.target.value)}
              className="border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm text-gray-700"
            />
            {(dateStart || dateEnd) && (
              <button
                onClick={() => { setDateStart(''); setDateEnd(''); }}
                className="text-xs text-red-600 hover:underline px-2"
              >
                Reset
              </button>
            )}
            <button
              onClick={() => setShowSectionFilter((v) => !v)}
              className="flex items-center gap-1 text-xs font-semibold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-lg ml-1"
            >
              <span>Sections ({Object.values(selectedSections).filter(Boolean).length}/{SECTION_DEFS.length})</span>
              {showSectionFilter ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
          </div>
        </div>

        {showSectionFilter && (
          <div className="pt-3 border-t border-gray-100">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold uppercase text-gray-500">Included Sections in XLSX & PDF</span>
              <div className="flex gap-3 text-xs">
                <button onClick={() => toggleAllSections(true)} className="text-indigo-600 hover:underline font-medium">
                  Select All
                </button>
                <button onClick={() => toggleAllSections(false)} className="text-gray-500 hover:underline">
                  Clear All
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {SECTION_DEFS.map((sec) => {
                const disabledByScope =
                  (scope === 'physical' && sec.group === 'digital') ||
                  (scope === 'digital' && sec.group === 'physical');
                const checked = selectedSections[sec.id] && !disabledByScope;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    disabled={disabledByScope}
                    onClick={() => toggleSection(sec.id)}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-left text-sm transition-colors ${
                      disabledByScope
                        ? 'opacity-40 bg-gray-50 border-gray-200 cursor-not-allowed'
                        : checked
                        ? 'bg-indigo-50 border-indigo-200 text-indigo-900 font-medium'
                        : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    {checked ? <CheckSquare size={16} className="text-indigo-600 shrink-0" /> : <Square size={16} className="text-gray-400 shrink-0" />}
                    <span className="truncate">{sec.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Printable & Live Snapshot Summary */}
      <div ref={printRef} className="space-y-6">
        {/* Print-only Header */}
        <div className="hidden print:block border-b-2 border-indigo-700 pb-4 mb-4">
          <h1 className="text-2xl font-bold text-indigo-800">Mabox.ma — Complete Data Snapshot</h1>
          <p className="text-sm text-gray-600">
            Generated at: {formatDateTime(snapshotTime)} | Scope: {scope.toUpperCase()}
          </p>
        </div>

        {/* Live Snapshot KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white p-5 rounded-xl shadow-sm border border-gray-100">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold uppercase text-gray-500">Treasury & Banks Now</span>
              <Landmark size={18} className="text-emerald-600" />
            </div>
            <p className="text-2xl font-bold text-emerald-600">{formatCurrency(summary.combinedBankTotal)}</p>
            <p className="text-xs text-gray-500 mt-1">
              {treasuryRows.length} accounts (Phys: {formatCurrency(summary.physicalBankTotal)} | Dig: {formatCurrency(summary.digitalBankTotal)})
            </p>
          </div>

          <div className="bg-white p-5 rounded-xl shadow-sm border border-gray-100">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold uppercase text-gray-500">Total Stock Value</span>
              <Package size={18} className="text-blue-600" />
            </div>
            <p className="text-2xl font-bold text-blue-600">
              {formatCurrency(
                (scope !== 'digital' ? summary.physicalStockValue : 0) +
                (scope !== 'physical' ? summary.digitalStockValue : 0)
              )}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              Phys: {physicalStockRows.length} SKUs ({summary.physicalStockUnits} u) | Dig: {digitalStockRows.length} prod ({summary.digitalCreditsTotal} cr)
            </p>
          </div>

          <div className="bg-white p-5 rounded-xl shadow-sm border border-gray-100">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold uppercase text-gray-500">Supplier Debts Now</span>
              <Truck size={18} className="text-amber-600" />
            </div>
            <p className="text-2xl font-bold text-amber-600">
              {formatCurrency(
                (scope !== 'digital' ? summary.physicalSupplierDebt : 0) +
                (scope !== 'physical' ? summary.digitalSupplierDebt : 0)
              )}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              Phys: {physicalSupplierRows.length} | Dig: {digitalSupplierRows.length} panels
            </p>
          </div>

          <div className="bg-white p-5 rounded-xl shadow-sm border border-gray-100">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold uppercase text-gray-500">Transactions & Subs</span>
              <ArrowRightLeft size={18} className="text-indigo-600" />
            </div>
            <p className="text-2xl font-bold text-indigo-600">
              {(scope !== 'digital' ? physicalActiveTransactions.length + physicalArchivedTransactions.length : 0) +
                (scope !== 'physical' ? digitalTransactionRows.length : 0)}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              Phys: {physicalActiveTransactions.length} (+{physicalArchivedTransactions.length} arch) | Dig: {digitalTransactionRows.length} | Subs: {subscriptionRows.length}
            </p>
          </div>
        </div>

        {/* Section Tabs (Screen) */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
          <div className="flex overflow-x-auto border-b border-gray-200 px-2 pt-2 gap-1 print:hidden">
            {previewTabs.map((tab) => {
              const Icon = tab.icon;
              const active = effectiveTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActivePreviewTab(tab.id)}
                  className={`flex items-center gap-2 px-3.5 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
                    active
                      ? 'border-indigo-600 text-indigo-600 bg-indigo-50/50 rounded-t-lg'
                      : 'border-transparent text-gray-500 hover:text-gray-800 hover:bg-gray-50 rounded-t-lg'
                  }`}
                >
                  <Icon size={16} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="p-4 overflow-x-auto">
            {/* TREASURY TABLE */}
            {effectiveTab === 'treasury' && (
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Account</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Mode</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Type</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Initial</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Inflows</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Outflows</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Current Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {treasuryRows.map((r) => (
                    <tr key={r.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 font-medium text-gray-900">{r.name}</td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${r.mode === 'Digital' ? 'bg-purple-100 text-purple-700' : 'bg-blue-100 text-blue-700'}`}>
                          {r.mode}
                        </span>
                      </td>
                      <td className="px-4 py-3 uppercase text-xs text-gray-500">{r.type}</td>
                      <td className="px-4 py-3 text-right text-gray-600">{formatCurrency(r.initialBalance)}</td>
                      <td className="px-4 py-3 text-right text-green-600">+{formatCurrency(r.inflows)}</td>
                      <td className="px-4 py-3 text-right text-red-600">-{formatCurrency(r.outflows)}</td>
                      <td className="px-4 py-3 text-right font-bold text-gray-900">{formatCurrency(r.currentBalance)}</td>
                    </tr>
                  ))}
                  {treasuryRows.length === 0 && (
                    <tr><td colSpan="7" className="px-4 py-8 text-center text-gray-400">No bank accounts found.</td></tr>
                  )}
                </tbody>
                {treasuryRows.length > 0 && (
                  <tfoot className="bg-gray-50 font-bold">
                    <tr>
                      <td colSpan="3" className="px-4 py-3 text-gray-800">TOTAL AT THIS MOMENT</td>
                      <td className="px-4 py-3 text-right">{formatCurrency(treasuryRows.reduce((s, r) => s + r.initialBalance, 0))}</td>
                      <td className="px-4 py-3 text-right text-green-700">+{formatCurrency(treasuryRows.reduce((s, r) => s + r.inflows, 0))}</td>
                      <td className="px-4 py-3 text-right text-red-700">-{formatCurrency(treasuryRows.reduce((s, r) => s + r.outflows, 0))}</td>
                      <td className="px-4 py-3 text-right text-emerald-700">{formatCurrency(summary.combinedBankTotal)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            )}

            {/* PHYSICAL STOCK TABLE */}
            {effectiveTab === 'physical_stock' && (
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Item</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Category</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Supplier</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Qty</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Status</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Buy Price</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Sell Price</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Stock Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {physicalStockRows.map((r) => (
                    <tr key={r.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 font-medium text-gray-900">{r.name}</td>
                      <td className="px-4 py-3 text-gray-500">{r.category}</td>
                      <td className="px-4 py-3 text-gray-500">{r.supplier}</td>
                      <td className="px-4 py-3 text-right font-semibold">{r.quantity}</td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                          r.status === 'Available' ? 'bg-green-100 text-green-700' : r.status === 'Low Stock' ? 'bg-amber-100 text-amber-700' : 'bg-red-100 text-red-700'
                        }`}>
                          {r.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">{formatCurrency(r.buyPrice)}</td>
                      <td className="px-4 py-3 text-right">{formatCurrency(r.sellPrice)}</td>
                      <td className="px-4 py-3 text-right font-bold text-gray-900">{formatCurrency(r.stockValue)}</td>
                    </tr>
                  ))}
                  {physicalStockRows.length === 0 && (
                    <tr><td colSpan="8" className="px-4 py-8 text-center text-gray-400">No physical inventory items found.</td></tr>
                  )}
                </tbody>
              </table>
            )}

            {/* PHYSICAL SUPPLIERS TABLE */}
            {effectiveTab === 'physical_suppliers' && (
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Supplier</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Contact</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Total Purchases</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Total Paid</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Balance Owed</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Products</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {physicalSupplierRows.map((r) => (
                    <tr key={r.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 font-medium text-gray-900">{r.name}</td>
                      <td className="px-4 py-3 text-gray-500">{r.contact}</td>
                      <td className="px-4 py-3 text-right">{formatCurrency(r.totalPurchases)}</td>
                      <td className="px-4 py-3 text-right text-green-600">{formatCurrency(r.totalPaid)}</td>
                      <td className={`px-4 py-3 text-right font-bold ${r.balance > 0 ? 'text-red-600' : 'text-gray-700'}`}>{formatCurrency(r.balance)}</td>
                      <td className="px-4 py-3 text-gray-500 max-w-xs truncate">{r.products}</td>
                    </tr>
                  ))}
                  {physicalSupplierRows.length === 0 && (
                    <tr><td colSpan="6" className="px-4 py-8 text-center text-gray-400">No physical suppliers found.</td></tr>
                  )}
                </tbody>
              </table>
            )}

            {/* PHYSICAL TRANSACTIONS TABLE */}
            {(effectiveTab === 'physical_transactions' || effectiveTab === 'archived_transactions') && (
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Date</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Type</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Status</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Party</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Item</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Qty</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Amount</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Bank Account</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {(effectiveTab === 'physical_transactions' ? physicalActiveTransactions : physicalArchivedTransactions).slice(0, 100).map((r) => (
                    <tr key={r.id} className="hover:bg-gray-50">
                      <td className="px-4 py-2.5 whitespace-nowrap text-gray-600">{r.date}</td>
                      <td className="px-4 py-2.5 uppercase text-xs font-semibold text-gray-700">{r.type}</td>
                      <td className="px-4 py-2.5 text-xs">{r.status}</td>
                      <td className="px-4 py-2.5 text-gray-900">{r.party}</td>
                      <td className="px-4 py-2.5 text-gray-700">{r.itemName}</td>
                      <td className="px-4 py-2.5 text-right">{r.quantity || '-'}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{formatCurrency(r.amount)}</td>
                      <td className="px-4 py-2.5 text-gray-500">{r.bankAccount}</td>
                    </tr>
                  ))}
                  {(effectiveTab === 'physical_transactions' ? physicalActiveTransactions : physicalArchivedTransactions).length === 0 && (
                    <tr><td colSpan="8" className="px-4 py-8 text-center text-gray-400">No transactions found.</td></tr>
                  )}
                </tbody>
              </table>
            )}

            {/* DIGITAL STOCK TABLE */}
            {effectiveTab === 'digital_stock' && (
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Product</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Category</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Credits / Qty</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Buy Price</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Sell Price</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Stock Value</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Credit Rules</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {digitalStockRows.map((r) => (
                    <tr key={r.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 font-medium text-gray-900">{r.name}</td>
                      <td className="px-4 py-3 text-gray-500">{r.category}</td>
                      <td className="px-4 py-3 text-right font-semibold">{r.quantity}</td>
                      <td className="px-4 py-3 text-right">{formatCurrency(r.buyPrice)}</td>
                      <td className="px-4 py-3 text-right">{formatCurrency(r.sellPrice)}</td>
                      <td className="px-4 py-3 text-right font-bold text-gray-900">{formatCurrency(r.stockValue)}</td>
                      <td className="px-4 py-3 text-xs text-gray-500">{r.creditRules}</td>
                    </tr>
                  ))}
                  {digitalStockRows.length === 0 && (
                    <tr><td colSpan="7" className="px-4 py-8 text-center text-gray-400">No digital products found.</td></tr>
                  )}
                </tbody>
              </table>
            )}

            {/* DIGITAL SUPPLIERS TABLE */}
            {effectiveTab === 'digital_suppliers' && (
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Supplier / Panel</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Contact</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Phone</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Total Purchases</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Total Paid</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Balance Owed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {digitalSupplierRows.map((r) => (
                    <tr key={r.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 font-medium text-gray-900">{r.name}</td>
                      <td className="px-4 py-3 text-gray-500">{r.contact}</td>
                      <td className="px-4 py-3 text-gray-500">{r.phone}</td>
                      <td className="px-4 py-3 text-right">{formatCurrency(r.totalPurchases)}</td>
                      <td className="px-4 py-3 text-right text-green-600">{formatCurrency(r.totalPaid)}</td>
                      <td className={`px-4 py-3 text-right font-bold ${r.balance > 0 ? 'text-red-600' : 'text-gray-700'}`}>{formatCurrency(r.balance)}</td>
                    </tr>
                  ))}
                  {digitalSupplierRows.length === 0 && (
                    <tr><td colSpan="6" className="px-4 py-8 text-center text-gray-400">No digital suppliers found.</td></tr>
                  )}
                </tbody>
              </table>
            )}

            {/* DIGITAL SUBSCRIPTIONS TABLE */}
            {effectiveTab === 'digital_subscriptions' && (
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Customer</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Phone</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Product</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Months</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Start</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">End</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Amount</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {subscriptionRows.slice(0, 100).map((r) => (
                    <tr key={r.id} className="hover:bg-gray-50">
                      <td className="px-4 py-2.5 font-medium text-gray-900">{r.customerName}</td>
                      <td className="px-4 py-2.5 text-gray-500">{r.customerPhone}</td>
                      <td className="px-4 py-2.5 text-gray-700">{r.productName}</td>
                      <td className="px-4 py-2.5 text-right">{r.durationMonths}</td>
                      <td className="px-4 py-2.5 text-gray-600">{r.startDate}</td>
                      <td className="px-4 py-2.5 text-gray-600">{r.endDate}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{formatCurrency(r.amountPaid)}</td>
                      <td className="px-4 py-2.5 text-xs">{r.status}</td>
                    </tr>
                  ))}
                  {subscriptionRows.length === 0 && (
                    <tr><td colSpan="8" className="px-4 py-8 text-center text-gray-400">No subscriptions found.</td></tr>
                  )}
                </tbody>
              </table>
            )}

            {/* DIGITAL TRANSACTIONS TABLE */}
            {effectiveTab === 'digital_transactions' && (
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Date</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Type</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Status</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Description</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">Amount</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Bank Account</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Supplier</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {digitalTransactionRows.slice(0, 100).map((r) => (
                    <tr key={r.id} className="hover:bg-gray-50">
                      <td className="px-4 py-2.5 whitespace-nowrap text-gray-600">{r.date}</td>
                      <td className="px-4 py-2.5 uppercase text-xs font-semibold text-gray-700">{r.type}</td>
                      <td className="px-4 py-2.5 text-xs">{r.status}</td>
                      <td className="px-4 py-2.5 text-gray-900">{r.itemName}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{formatCurrency(r.amount)}</td>
                      <td className="px-4 py-2.5 text-gray-500">{r.bankAccount}</td>
                      <td className="px-4 py-2.5 text-gray-500">{r.supplier}</td>
                    </tr>
                  ))}
                  {digitalTransactionRows.length === 0 && (
                    <tr><td colSpan="7" className="px-4 py-8 text-center text-gray-400">No digital transactions found.</td></tr>
                  )}
                </tbody>
              </table>
            )}

            {/* CONFIGS TABLE */}
            {effectiveTab === 'configs' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <h4 className="font-bold text-gray-800 mb-3">Delivery Companies & City Rates</h4>
                  <table className="min-w-full divide-y divide-gray-200 text-sm border rounded-lg overflow-hidden">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-2.5 text-left text-xs font-semibold text-gray-500 uppercase">Company</th>
                        <th className="px-4 py-2.5 text-left text-xs font-semibold text-gray-500 uppercase">City</th>
                        <th className="px-4 py-2.5 text-right text-xs font-semibold text-gray-500 uppercase">Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {deliveryConfig.flatMap((c) =>
                        c.rates && c.rates.length > 0
                          ? c.rates.map((r, idx) => (
                              <tr key={`${c.id}-${idx}`}>
                                <td className="px-4 py-2 font-medium text-gray-900">{c.name}</td>
                                <td className="px-4 py-2 text-gray-600">{r.city}</td>
                                <td className="px-4 py-2 text-right font-semibold">{formatCurrency(r.cost)}</td>
                              </tr>
                            ))
                          : [
                              <tr key={c.id}>
                                <td className="px-4 py-2 font-medium text-gray-900">{c.name}</td>
                                <td className="px-4 py-2 text-gray-400">-</td>
                                <td className="px-4 py-2 text-right">{formatCurrency(0)}</td>
                              </tr>
                            ]
                      )}
                      {deliveryConfig.length === 0 && (
                        <tr><td colSpan="3" className="px-4 py-6 text-center text-gray-400">No delivery config.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
                <div>
                  <h4 className="font-bold text-gray-800 mb-3">Packaging Options</h4>
                  <table className="min-w-full divide-y divide-gray-200 text-sm border rounded-lg overflow-hidden">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-2.5 text-left text-xs font-semibold text-gray-500 uppercase">Option</th>
                        <th className="px-4 py-2.5 text-right text-xs font-semibold text-gray-500 uppercase">Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {packagingConfig.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-2 font-medium text-gray-900">{p.name}</td>
                          <td className="px-4 py-2 text-right font-semibold">{formatCurrency(p.cost)}</td>
                        </tr>
                      ))}
                      {packagingConfig.length === 0 && (
                        <tr><td colSpan="2" className="px-4 py-6 text-center text-gray-400">No packaging config.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Preview note if large table */}
            {((effectiveTab === 'physical_transactions' && physicalActiveTransactions.length > 100) ||
              (effectiveTab === 'archived_transactions' && physicalArchivedTransactions.length > 100) ||
              (effectiveTab === 'digital_subscriptions' && subscriptionRows.length > 100) ||
              (effectiveTab === 'digital_transactions' && digitalTransactionRows.length > 100)) && (
              <p className="text-xs text-gray-500 mt-3 text-center">
                Showing the first 100 rows in preview. Downloading XLSX or PDF exports all records.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default AllDataView;
