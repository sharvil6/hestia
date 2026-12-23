"""Pinned recipes: the favourites a user keeps at the top of their home page.

Pins are personal (the cookbook itself is shared by the household), so every
route here acts on the signed-in user's own pins only. PUT and DELETE are
idempotent, which lets a client toggle optimistically and retry safely.
"""

from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

import models, schemas
from auth.deps import get_current_user
from database import get_db

router = APIRouter(prefix="/pins", tags=["Pins"])

# Far past where pins stop meaning "favourites"; just a guard against a looping client.
MAX_PINS_PER_USER = 200


@router.get("/", response_model=List[schemas.RecipePinResponse])
def list_pins(db: Session = Depends(get_db), user=Depends(get_current_user)):
    return (
        db.query(models.RecipePin)
        .filter(models.RecipePin.user_id == user.id)
        .order_by(models.RecipePin.pinned_at.desc(), models.RecipePin.recipe_id)
        .all()
    )


@router.put("/{recipe_id}", response_model=schemas.RecipePinResponse)
def pin_recipe(recipe_id: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    existing = db.get(models.RecipePin, (user.id, recipe_id))
    if existing is not None:
        return existing
    if db.get(models.Recipe, recipe_id) is None:
        raise HTTPException(status_code=404, detail="Recipe not found")
    count = db.query(models.RecipePin).filter(models.RecipePin.user_id == user.id).count()
    if count >= MAX_PINS_PER_USER:
        raise HTTPException(status_code=400, detail=f"You can pin at most {MAX_PINS_PER_USER} recipes.")
    pin = models.RecipePin(user_id=user.id, recipe_id=recipe_id)
    db.add(pin)
    db.commit()
    db.refresh(pin)
    return pin


@router.delete("/{recipe_id}")
def unpin_recipe(recipe_id: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    db.query(models.RecipePin).filter(
        models.RecipePin.user_id == user.id, models.RecipePin.recipe_id == recipe_id
    ).delete()
    db.commit()
    return {"ok": True}
