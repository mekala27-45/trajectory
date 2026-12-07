"""model call latency on steps

The agent loop now times every model call and records it on the step that carries the
call's tokens. It is kept on the step row so a trajectory read back through the API says
the same thing as its record on disk.

Revision ID: 797ca744c350
Revises: 7c1d2e9a4b60
Created: 2026-12-07 15:00:00+00:00
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "797ca744c350"
down_revision: str | None = "7c1d2e9a4b60"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Nullable with no default: every step stored before this revision was never timed,
    # and a zero would read as a call that took no time at all.
    op.add_column("steps", sa.Column("model_latency_ms", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("steps", "model_latency_ms")
