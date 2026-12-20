"""Keep the hidden test identity on each run, leaving historical runs unknown."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d310fbca2189"
down_revision: str | None = "797ca744c350"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("verifier_sha256", sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "verifier_sha256")
