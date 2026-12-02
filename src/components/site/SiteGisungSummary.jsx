import React, { useEffect, useMemo, useState } from 'react';
import {
  Box,
  Typography,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Chip,
  CircularProgress,
} from '@mui/material';
import { collection, doc, getDocs, onSnapshot, query, serverTimestamp, updateDoc, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { formatNumber } from '../../utils/formatUtils';

function seqNum(sequence) {
  return parseInt(String(sequence || '').replace('차', ''), 10) || 0;
}

function calcBalance(row, allRows, contractAmount, advance) {
  if (row.isException) return 0;
  const currentSeq = seqNum(row.sequence);
  const totalGisung = allRows
    .filter((g) => {
      const gSeq = seqNum(g.sequence);
      return (
        g.claimStatus === '청구완료' &&
        !g.isException &&
        gSeq > 0 &&
        gSeq <= currentSeq
      );
    })
    .reduce((sum, g) => sum + (Number(g.gisungAmount) || 0), 0);
  return (Number(contractAmount) || 0) - (Number(advance) || 0) - totalGisung;
}

/**
 * 현장상세정보 — 기타사항 아래 기성현황 요약
 * 차수 · 기성월 · 선급금 · 전회기성 · 금회기성 · 잔액 · 청구상태 · 입금확인
 */
const PAYMENT_CYCLE = ['미입금', '입금완료', '일부분', '악성'];

function nextPaymentStatus(current) {
  const idx = PAYMENT_CYCLE.indexOf(current || '미입금');
  if (idx === -1) return '입금완료';
  return PAYMENT_CYCLE[(idx + 1) % PAYMENT_CYCLE.length];
}

function paymentChipSx(status) {
  const paid = status === '입금완료';
  const partial = status === '일부분';
  const bad = status === '악성';
  return {
    height: 24,
    fontWeight: 700,
    cursor: 'pointer',
    bgcolor: paid ? '#ffd600' : partial ? '#ff9800' : bad ? '#f44336' : '#757575',
    color: paid ? '#000' : '#fff',
    '&:hover': {
      bgcolor: paid ? '#ffed4e' : partial ? '#ffb74d' : bad ? '#ef5350' : '#616161',
    },
  };
}

async function syncClaimStatusToClaims(gisungItem, newStatus) {
  try {
    const claimsSnapshot = await getDocs(
      query(collection(db, 'claims'), where('siteName', '==', gisungItem.name))
    );
    if (claimsSnapshot.empty) return;

    const claimStatusMap = { 청구완료: 'O', 미청구: 'X' };
    const newClaimStatus = claimStatusMap[newStatus] || 'X';
    const gisungSequence = gisungItem.sequence || '';
    const gisungAmount = Number(gisungItem.gisungAmount) || 0;

    for (const claimDoc of claimsSnapshot.docs) {
      const claim = claimDoc.data();
      const amountMatch = Math.abs(gisungAmount - (Number(claim.claimAmount) || 0)) < 1;
      if ((claim.sequence || '') === gisungSequence && amountMatch) {
        await updateDoc(doc(db, 'claims', claimDoc.id), {
          claimStatus: newClaimStatus,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    console.error('청구페이지 연동 실패:', error);
  }
}

export default function SiteGisungSummary({ selectedSite, form, isMobile }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [updatingKey, setUpdatingKey] = useState('');

  const siteName = selectedSite?.name || form?.name || '';
  const siteId = selectedSite?.id || '';
  const contractAmount = Number(form?.contractAmount ?? selectedSite?.contractAmount ?? 0) || 0;
  const advance = Number(form?.advance ?? selectedSite?.advance ?? 0) || 0;

  useEffect(() => {
    if (!siteName && !siteId) {
      setRows([]);
      return undefined;
    }

    setLoading(true);
    let unsub = null;

    try {
      // 현장명으로 구독 (기성관리와 동일 키). siteId만 있는 문서도 클라이언트에서 병합.
      const q = siteName
        ? query(collection(db, 'gisung'), where('name', '==', siteName))
        : query(collection(db, 'gisung'), where('siteId', '==', siteId));

      unsub = onSnapshot(
        q,
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          list.sort((a, b) => {
            const sa = seqNum(a.sequence);
            const sb = seqNum(b.sequence);
            if (sa !== sb) return sa - sb;
            return String(a.gisungMonth || '').localeCompare(String(b.gisungMonth || ''));
          });
          setRows(list);
          setLoading(false);
        },
        (err) => {
          console.warn('현장 기성현황 구독 실패:', err);
          setRows([]);
          setLoading(false);
        }
      );
    } catch (e) {
      console.warn('현장 기성현황 쿼리 실패:', e);
      setRows([]);
      setLoading(false);
    }

    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, [siteName, siteId]);

  const displayRows = useMemo(() => rows, [rows]);

  const handleClaimStatusChange = async (row) => {
    if (updatingKey) return;
    const newStatus = row.claimStatus === '청구완료' ? '미청구' : '청구완료';
    setUpdatingKey(`${row.id}-claim`);
    try {
      await updateDoc(doc(db, 'gisung', row.id), {
        claimStatus: newStatus,
        updatedAt: serverTimestamp(),
      });
      await syncClaimStatusToClaims(row, newStatus);
    } catch (error) {
      console.error('청구상태 변경 실패:', error);
      alert('청구상태 변경에 실패했습니다: ' + error.message);
    } finally {
      setUpdatingKey('');
    }
  };

  const handlePaymentStatusChange = async (row) => {
    if (updatingKey) return;
    const newStatus = nextPaymentStatus(row.paymentStatus);
    setUpdatingKey(`${row.id}-payment`);
    try {
      await updateDoc(doc(db, 'gisung', row.id), {
        paymentStatus: newStatus,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      console.error('입금확인 변경 실패:', error);
      alert('입금확인 변경에 실패했습니다: ' + error.message);
    } finally {
      setUpdatingKey('');
    }
  };

  if (!selectedSite && !siteName) return null;

  return (
    <Box
      sx={{
        mt: 1,
        p: isMobile ? 1 : 1.25,
        bgcolor: '#2a2b32',
        borderRadius: 1,
        border: '1px solid #444',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 0.75 }}>
        <Typography
          variant="caption"
          sx={{
            color: '#fff',
            fontWeight: 700,
            fontSize: isMobile ? '0.9rem' : '1rem',
          }}
        >
          기성현황
        </Typography>
        {loading && <CircularProgress size={16} sx={{ color: '#90caf9' }} />}
      </Box>

      {!loading && displayRows.length === 0 ? (
        <Typography sx={{ color: '#888', fontSize: isMobile ? '0.8rem' : '0.9rem', py: 0.5 }}>
          등록된 기성 내역이 없습니다.
        </Typography>
      ) : (
        <TableContainer
          sx={{
            maxHeight: isMobile ? 220 : 280,
            overflowX: 'auto',
            overflowY: 'auto',
            '&::-webkit-scrollbar': { height: 6, width: 6 },
            '&::-webkit-scrollbar-thumb': { bgcolor: '#555', borderRadius: 3 },
          }}
        >
          <Table size="small" stickyHeader sx={{ minWidth: isMobile ? 680 : 760 }}>
            <TableHead>
              <TableRow>
                {['차수', '기성월', '선급금', '전회기성', '금회기성', '잔액', '청구상태', '입금확인'].map((h) => (
                  <TableCell
                    key={h}
                    sx={{
                      bgcolor: '#1e1f24',
                      color: '#bbb',
                      fontWeight: 700,
                      py: 0.65,
                      px: 1,
                      fontSize: isMobile ? '0.8rem' : '0.9rem',
                      whiteSpace: 'nowrap',
                      borderBottom: '1px solid #444',
                    }}
                  >
                    {h}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {displayRows.map((row) => {
                const balance = calcBalance(row, displayRows, contractAmount, advance);
                const claimOk = row.claimStatus === '청구완료';
                const paymentLabel = row.paymentStatus || '미입금';
                return (
                  <TableRow
                    key={row.id}
                    sx={{
                      '&:hover': { bgcolor: 'rgba(255,255,255,0.04)' },
                      bgcolor: row.isException ? 'rgba(255,152,0,0.08)' : 'transparent',
                    }}
                  >
                    <TableCell sx={cellSx(isMobile)}>
                      <Chip
                        label={row.sequence || '-'}
                        size="small"
                        sx={{ height: 24, fontSize: isMobile ? '0.75rem' : '0.8rem', bgcolor: '#ff6b35', color: '#fff', fontWeight: 700 }}
                      />
                    </TableCell>
                    <TableCell sx={cellSx(isMobile, '#90caf9')}>{row.gisungMonth || '-'}</TableCell>
                    <TableCell sx={cellSx(isMobile, '#ffd600')}>{formatNumber(advance, true)}</TableCell>
                    <TableCell sx={cellSx(isMobile, '#ce93d8')}>
                      {row.isException ? formatNumber(0, true) : formatNumber(row.prevGisung, true)}
                    </TableCell>
                    <TableCell sx={cellSx(isMobile, '#ef5350')}>
                      {formatNumber(row.gisungAmount ?? row.currentGisung, true)}
                    </TableCell>
                    <TableCell sx={cellSx(isMobile, '#66bb6a')}>{formatNumber(balance, true)}</TableCell>
                    <TableCell sx={cellSx(isMobile)}>
                      <Chip
                        label={claimOk ? '청구완료' : '미청구'}
                        size="small"
                        clickable
                        disabled={!!updatingKey}
                        onClick={() => handleClaimStatusChange(row)}
                        sx={{
                          height: 24,
                          fontSize: isMobile ? '0.75rem' : '0.8rem',
                          bgcolor: claimOk ? '#4caf50' : '#ff9800',
                          color: '#fff',
                          fontWeight: 700,
                          cursor: 'pointer',
                          '&:hover': { bgcolor: claimOk ? '#45a049' : '#f57c00' },
                        }}
                      />
                    </TableCell>
                    <TableCell sx={cellSx(isMobile)}>
                      <Chip
                        label={paymentLabel}
                        size="small"
                        clickable
                        disabled={!!updatingKey}
                        onClick={() => handlePaymentStatusChange(row)}
                        sx={{
                          ...paymentChipSx(paymentLabel),
                          fontSize: isMobile ? '0.75rem' : '0.8rem',
                        }}
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Box>
  );
}

function cellSx(isMobile, color = '#eee') {
  return {
    color,
    py: 0.6,
    px: 1,
    fontSize: isMobile ? '0.8rem' : '0.9rem',
    fontWeight: 600,
    whiteSpace: 'nowrap',
    borderBottom: '1px solid #333',
  };
}
