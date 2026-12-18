import React, { useState } from 'react';
import { useRestaurant } from '../../context/RestaurantContext';
import { useAuth } from '../../context/AuthContext';
import { UserRole } from '../../types';
import { normalizeUserRole } from '../../utils/auth';
import {
  importDataFromFirestoreToCloudSql,
  FirestoreImportProgress,
  FirestoreImportSummary,
} from '../../services/firestoreImporter';
import {
  Building2,
  ShieldCheck,
  Coins,
  Sliders,
  Check,
  Database,
  DownloadCloud,
  CheckCircle2,
  AlertTriangle,
  Loader2,
} from 'lucide-react';

interface BranchConfigViewProps {
  onNavigateToButtons?: () => void;
}

export const BranchConfigView: React.FC<BranchConfigViewProps> = ({ onNavigateToButtons }) => {
  const { branches, currentBranch, setCurrentBranchId } = useRestaurant();
  const { currentUser } = useAuth();
  const isAdmin = normalizeUserRole(currentUser?.role) === 'administrador';

  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<FirestoreImportProgress | null>(null);
  const [importSummary, setImportSummary] = useState<FirestoreImportSummary | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const handleImportFromFirestore = async (mode: 'auto' | 'cache' = 'auto') => {
    if (isImporting) return;
    setIsImporting(true);
    setImportError(null);
    setImportSummary(null);
    setImportProgress(null);

    try {
      const summary = await importDataFromFirestoreToCloudSql({
        mode,
        replaceSeed: true,
        onProgress: (progress) => {
          setImportProgress({ ...progress });
        },
      });
      setImportSummary(summary);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'No se pudo completar la importación.');
    } finally {
      setIsImporting(false);
    }
  };

  // Matriz de permisos configurables por rol
  const rolePermissions: Array<{
    role: UserRole;
    title: string;
    description: string;
    permissions: string[];
  }> = [
    {
      role: 'administrador',
      title: 'Administrador (Acceso Total)',
      description: 'Acceso irrestricto y completo a todas las sucursales, finanzas, inventarios, compras, informes y configuraciones.',
      permissions: [
        'Acceso total a todos los módulos y apartados del sistema',
        'Gestión de usuarios, roles y sucursales autorizadas',
        'Configuración de cartas, productos, recetas y salones',
        'Administración de compras, desembolsos, proveedores y gastos',
        'Consultar informes y estadísticas avanzadas con exportación',
        'Apertura, arqueo, cierre y movimientos de caja',
        'Operación de pedidos, mesas, cocina, domicilios e ingresos',
      ],
    },
    {
      role: 'asesor',
      title: 'Asesor (Apartado Operación)',
      description: 'Acceso exclusivo al apartado Operación para la atención comercial diaria y cuadre de caja.',
      permissions: [
        'Acceso al módulo Inicio y Tablero Principal de Pedidos',
        'Crear, editar y cobrar Pedidos Comerciales',
        'Control y gestión de Mesas y Salón (abrir cuentas, rondas, pre-cuentas)',
        'Despacho y seguimiento de Domicilios y Pedidos para Llevar',
        'Apertura de turno, registro de bases y cierre de Caja con arqueo',
        'Módulo de Ingresos, registro de Otros Ingresos y emisión de comprobantes',
        'Visualización de monitor de cocina (KDS) para seguimiento de comandas',
      ],
    },
    {
      role: 'cocinero',
      title: 'Cocinero (Únicamente Cocina)',
      description: 'Acceso únicamente a la parte de cocina para visualización y preparación de comandas en tiempo real.',
      permissions: [
        'Acceso único y exclusivo al Monitor KDS de Cocina',
        'Visualización de comandas en tiempo real filtradas por estación',
        'Marcar comandas y platos en preparación',
        'Marcar comandas y platos listos para servir o despachar',
        'Consultar notas de preparación, términos de carne y alérgenos',
      ],
    },
  ];

  return (
    <div className="space-y-6">
      {/* 1. Sucursales Colmena */}
      <div className="bg-[#14131a] p-5 rounded-2xl border border-[#2d281e] shadow-xl">
        <div className="flex items-center gap-2 pb-3 border-b border-[#2d281e] mb-4">
          <Building2 className="w-5 h-5 text-[#d4af37]" />
          <div>
            <h3 className="font-bold text-sm text-[#fef3c7]">Sucursales del Sistema Colmena</h3>
            <p className="text-xs text-[#a8a29e]">
              Cada registro comercial, mesa, inventario y turno de caja pertenece estrictamente a una sucursal.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {branches.map((branch) => {
            const isSelected = currentBranch?.id === branch.id;
            return (
              <div
                key={branch.id}
                onClick={() => setCurrentBranchId(branch.id)}
                className={`p-4 rounded-xl border transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-[#1e1b15] border-[#d4af37] ring-1 ring-[#d4af37]/30 shadow-lg'
                    : 'bg-[#18171f] border-[#2d281e] hover:border-[#383124]'
                }`}
              >
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div>
                    <h4 className="font-bold text-sm text-[#fef3c7]">{branch.name}</h4>
                    <span className="text-xs text-[#a8a29e]">{branch.address}</span>
                  </div>
                  {isSelected && (
                    <span className="text-[10px] uppercase font-black px-2 py-0.5 rounded-full bg-[#d4af37] text-[#0e0e12]">
                      Activa
                    </span>
                  )}
                </div>

                <div className="mt-3 pt-2 border-t border-[#2d281e] flex items-center justify-between text-xs text-[#d6d3d1]">
                  <span>Teléfono: {branch.phone}</span>
                  {branch.receiptConfig?.showTax !== false && branch.taxRate > 0 && (
                    <span className="text-[#d4af37] font-bold">
                      Impoconsumo: {(branch.taxRate * 100).toFixed(0)}%
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. Parámetros Legales y Financieros Colombia */}
      <div className="bg-[#14131a] p-5 rounded-2xl border border-[#2d281e] shadow-xl">
        <h3 className="font-bold text-sm text-[#fef3c7] mb-3 flex items-center gap-2">
          <Coins className="w-4 h-4 text-[#d4af37]" />
          <span>Configuración Regional y Fiscal (Colombia)</span>
        </h3>

        <div
          className={`grid grid-cols-1 ${
            currentBranch && currentBranch.receiptConfig?.showTax !== false && currentBranch.taxRate > 0
              ? 'sm:grid-cols-3'
              : 'sm:grid-cols-2'
          } gap-3`}
        >
          <div className="bg-[#18171f] p-3.5 rounded-xl border border-[#2d281e]">
            <span className="text-[10px] uppercase font-bold text-[#a8a29e] block">Moneda de Operación</span>
            <span className="text-sm font-black text-[#fef3c7] mt-1 block">Pesos Colombianos (COP)</span>
            <span className="text-[11px] text-[#78716c]">Separador de miles punto ($ 25.000 COP)</span>
          </div>

          <div className="bg-[#18171f] p-3.5 rounded-xl border border-[#2d281e]">
            <span className="text-[10px] uppercase font-bold text-[#a8a29e] block">Zona Horaria Oficial</span>
            <span className="text-sm font-black text-[#d4af37] mt-1 block">America/Bogota (UTC-5)</span>
            <span className="text-[11px] text-[#78716c]">Registros y auditoría en hora colombiana</span>
          </div>

          {currentBranch && currentBranch.receiptConfig?.showTax !== false && currentBranch.taxRate > 0 && (
            <div className="bg-[#18171f] p-3.5 rounded-xl border border-[#2d281e]">
              <span className="text-[10px] uppercase font-bold text-[#a8a29e] block">Impuestos Gastronómicos</span>
              <span className="text-sm font-black text-emerald-400 mt-1 block">
                Impoconsumo {Math.round(currentBranch.taxRate * 100)}%
              </span>
              <span className="text-[11px] text-[#78716c]">Ley 1935 / Estatuto Tributario Art. 512-1</span>
            </div>
          )}
        </div>
      </div>

      {/* 3. Migración / Importación de respaldo desde Firestore (Solo Administradores) */}
      {isAdmin && (
        <div className="bg-[#14131a] p-5 rounded-2xl border border-[#2d281e] shadow-xl">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-[#2d281e] mb-4">
            <div className="flex items-center gap-2.5">
              <Database className="w-5 h-5 text-[#d4af37] shrink-0" />
              <div>
                <h3 className="font-bold text-sm text-[#fef3c7]">
                  Importar Respaldo Histórico desde Firestore
                </h3>
                <p className="text-xs text-[#a8a29e]">
                  Copia todos tus productos, pedidos, mesas, usuarios, cierres e historial desde Firestore hacia Cloud SQL. Si Firestore tiene cuota diaria agotada, intenta rescatar automáticamente los datos guardados en la caché local de este equipo.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto shrink-0">
              <button
                type="button"
                onClick={() => handleImportFromFirestore('cache')}
                disabled={isImporting}
                className="px-3.5 py-2.5 rounded-xl bg-[#18171f] border border-[#3a3326] text-[#fef3c7] font-bold text-xs flex items-center gap-2 hover:border-[#d4af37] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <Database className="w-3.5 h-3.5 text-[#d4af37]" />
                <span>Rescatar caché local</span>
              </button>
              <button
                type="button"
                onClick={() => handleImportFromFirestore('auto')}
                disabled={isImporting}
                className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#B77900] to-[#D6A21A] text-[#181818] font-black text-xs flex items-center gap-2 hover:brightness-110 shadow-md cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isImporting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Importando...</span>
                  </>
                ) : (
                  <>
                    <DownloadCloud className="w-4 h-4" />
                    <span>Importar datos desde Firestore</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {importProgress && isImporting && (
            <div className="bg-[#18171f] p-3.5 rounded-xl border border-[#2d281e] space-y-2">
              <div className="flex items-center justify-between text-xs text-[#d6d3d1]">
                <span>
                  Leyendo ({importProgress.sourceLabel === 'nube' ? 'Nube Firestore' : 'Caché local del equipo'}):{' '}
                  <strong className="text-[#d4af37]">{importProgress.currentCollection}</strong>
                </span>
                <span>
                  {importProgress.completedCollections} / {importProgress.totalCollections} ({importProgress.importedDocs} registros)
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-[#26231d] overflow-hidden">
                <div
                  className="h-full bg-[#d4af37] transition-all duration-300"
                  style={{
                    width: `${Math.round(
                      (importProgress.completedCollections / Math.max(1, importProgress.totalCollections)) * 100
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}

          {importError && (
            <div className="mt-3 bg-rose-950/40 border border-rose-500/40 rounded-xl p-3 flex items-start gap-2.5 text-xs text-rose-200">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{importError}</span>
            </div>
          )}

          {importSummary && (
            <div
              className={`mt-3 rounded-xl p-3.5 border text-xs space-y-2.5 ${
                importSummary.totalImportedDocs > 0
                  ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-100'
                  : 'bg-amber-950/40 border-amber-500/40 text-amber-100'
              }`}
            >
              <div className="flex items-start gap-2 font-bold">
                {importSummary.totalImportedDocs > 0 ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                )}
                <span>
                  {importSummary.totalImportedDocs > 0
                    ? `Importación completada: ${importSummary.totalImportedDocs} registros copiados a Cloud SQL (${importSummary.fromServerDocs} desde la nube, ${importSummary.fromCacheDocs} desde caché local).`
                    : importSummary.quotaExceeded
                    ? 'Google Firestore sigue bloqueado hoy por cuota diaria gratuita y este navegador no tenía registros en caché local.'
                    : 'No se encontraron registros adicionales para importar desde este navegador.'}
                </span>
              </div>

              {importSummary.quotaExceeded && (
                <p className="text-[11px] leading-relaxed opacity-95">
                  Para liberar la lectura de Firestore de inmediato (o esperar al reinicio a las 2:00 a.m. hora Colombia), puedes habilitar el desbloqueo en Firebase Console:{' '}
                  <a
                    href={importSummary.upgradeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="underline font-bold"
                  >
                    Abrir base de datos Firestore en Firebase Console
                  </a>
                </p>
              )}

              {importSummary.collectionsWithData.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {importSummary.collectionsWithData.map((c) => (
                    <span
                      key={c.collection}
                      className="px-2 py-0.5 rounded-md bg-black/25 border border-white/10 text-[11px]"
                    >
                      {c.collection}: {c.count} ({c.source === 'nube' ? 'nube' : 'caché'})
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. Matriz de Roles y Permisos de Personal */}
      <div className="bg-[#14131a] p-5 rounded-2xl border border-[#2d281e] shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-[#2d281e] mb-4 gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#d4af37]" />
            <div>
              <h3 className="font-bold text-sm text-[#fef3c7]">Matriz de Roles y Permisos del Personal</h3>
              <p className="text-xs text-[#a8a29e]">
                Administrador (Acceso total), Asesor (Operación) y Cocinero (Cocina KDS).
              </p>
            </div>
          </div>
          {onNavigateToButtons && (
            <button
              type="button"
              onClick={onNavigateToButtons}
              className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#B77900] to-[#D6A21A] text-[#181818] font-black text-xs flex items-center gap-2 hover:brightness-110 shadow-md cursor-pointer self-start sm:self-auto"
            >
              <Sliders className="w-4 h-4" />
              <span>Configurar Botones y Roles</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {rolePermissions.map((item) => (
            <div
              key={item.role}
              className="bg-[#18171f] p-4 rounded-xl border border-[#2d281e] flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <span className="w-7 h-7 rounded-lg bg-[#2b2416] text-[#d4af37] font-black text-xs flex items-center justify-center border border-[#d4af37]/40 uppercase">
                    {item.role[0]}
                  </span>
                  <h4 className="font-bold text-sm text-[#fef3c7]">{item.title}</h4>
                </div>
                <p className="text-xs text-[#a8a29e] mb-3 leading-relaxed">
                  {item.description}
                </p>

                <div className="space-y-1.5 pt-2 border-t border-[#26231d]">
                  <span className="text-[10px] uppercase font-bold text-[#d4af37] block">
                    Permisos Otorgados:
                  </span>
                  {item.permissions.map((p, idx) => (
                    <div key={idx} className="flex items-start gap-1.5 text-xs text-[#d6d3d1]">
                      <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                      <span>{p}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
