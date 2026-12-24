"""Store verification time on new runs and leave historical timings unknown."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "5e6a90b4c182"
down_revision: str | None = "d310fbca2189"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("verification_duration_ms", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "verification_duration_ms")
