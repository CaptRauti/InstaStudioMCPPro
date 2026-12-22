"""Optional offline CLIP classifier for flat and projected travel views."""
import os

PROMPTS = dict(forest='a dense forest of trees', coast='a seaside coastline with ocean water',
               city='an urban shopping street with buildings', viewpoint='a panoramic mountain valley vista',
               walk='people walking on a path', drive='driving on a road seen from a car',
               other='a close up detail or an indoor scene')


def classify(images):
    if not images or os.environ.get('INSTA360_SCENES') != '1':
        return [None]*len(images)
    os.environ['HF_HUB_OFFLINE'] = '1'
    import torch
    from transformers import CLIPModel, CLIPProcessor
    torch.set_num_threads(min(6, torch.get_num_threads()))
    model = 'openai/clip-vit-base-patch32'
    processor = CLIPProcessor.from_pretrained(model, local_files_only=True)
    net = CLIPModel.from_pretrained(model, local_files_only=True).eval()
    results = []
    with torch.inference_mode():
        for i in range(0, len(images), 12):
            args = processor(text=list(PROMPTS.values()), images=images[i:i+12], padding=True, return_tensors='pt')
            for row in net(**args).logits_per_image.softmax(-1):
                values, indices = row.topk(2)
                results.append(list(PROMPTS)[int(indices[0])] if values[0]-values[1] > .12 else 'uncertain')
    return results
